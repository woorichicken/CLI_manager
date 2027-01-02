import { EMPTY_SHELL_MESSAGE, emptyOpenCodeShell, openCodeBuiltins, OPENCODE_WINDOW_OPEN } from './opencodeCommands'
import type { Received } from './ControlApiService'
import { openCodeKeys, OPENCODE_TERMINAL_ANSWER, type OpenCodeFrame } from './opencodePrompt'
import { createHash } from 'node:crypto'
import type {
    AgentRetry,
    BackgroundTaskList,
    ChatCommand,
    ChatForkRequest,
    ChatForkResult,
    ChatSendOptions,
    ChatSendResult,
    DraftFromTerminalResult,
    DraftToTerminalResult,
    ChatAgent,
    CommandAgent,
    ConversationAgent,
    ConversationReadOptions,
    ConversationSnapshot,
    ConversationTurn,
    InterruptResult,
    PromptAnswer,
    PromptAnswerResult,
    PromptMenu,
    QueuedMessage,
    UnsentMessage
} from '../shared/conversation'
import { sameWords, startsWithWords, wordsOf, type ReadTurns, type StarTurnRef } from '../shared/stars'
import { ATTACHMENT_IMAGE_REF, CHAT_TURN_LIMIT, CHAT_TURN_MAX, DRAFT_TARGET_CHANGED, chatAgentOf, drivesChat, listsCommands, MAX_CHAT_TEXT_LENGTH, SCREEN_BEHIND_CODE, SENT_WAIT_MS, terminalCommand } from '../shared/conversation'
// the chat's own functions (pure): a phone may open what the chat shows as a link, by the same reading
import { AS_WRITTEN, addLinkedText, addTarget, mentionedPaths } from '../renderer/src/components/ChatView/chatMentions'
import { opencodeAwaitsSecondEsc, rowsThroughInputBox, rowsWithoutSnow, screenAgentMode, screenBackground, screenRetry, screenShowsBusy, screenShowsCodexPrompt, screenShowsInputBox } from './screenLines'
import { answerSteps, confirmTarget, KEYS, PromptAnswerError, readPrompt, withPlanText } from './promptScreen'
import { isPartOf, readPlanFile } from './planFile'
import { displayedToolOutput, type TranscriptReader, type WorkRead } from './TranscriptReader'
import { AGY_OUTPUT_REF, agyWholeOutput } from './transcript/agyTranscript'
import { holdsOnly, holdsWords, showsTailOf, type InputBox } from './TerminalMirror'
import { chatAttachmentRoot, readChatAttachmentImage } from './chatAttachments'
import { BackgroundTaskReader, settleBackground } from './transcript/backgroundTasks'
import type { AliasResolver } from '../shared/agentCommand'
import { remoteHostLabel } from '../shared/remoteSession'
import type { NoticeWaitReason, SessionRelationAnchor } from '../shared/types'
import { CLAUDE_DEFAULT_MODE, claudePermissionMode, forkBaseCommand, forkCommand, forkFirstMessage, forkSessionName, withPermissionMode } from './chatFork'
import { replyForThread, replyQuote, turnsAfterFork } from '../renderer/src/components/ChatView/threadTurns'
import { shownThreadTurnCount } from '../renderer/src/components/ChatView/chatLib'
import { briefSkips, holdsOwnWords, stripThreadBrief, withThreadBrief } from './threadBrief'
import { completeWorkTail, WORK_TURN_LIMIT, workTailDepth, workTurnInfo } from './workTurn'
import { stripBotPreamble } from './botPreamble'
import { OUTCOME_UNKNOWN_CODE } from './RemoteBots'
import { REMOTE_CHAT_HOME, tidyHostPath } from './RemoteFiles'
import { AGENT_STARTING_CODE, REMOTE_AGENT_STARTING } from './remoteResume'
import { BOT_PREAMBLE_TOO_LONG_CODE, withBotPreamble } from '../shared/bots'

/**
 * The Chat view's main-process side: one conversation per terminal session,
 * built from the agent's transcript file (TranscriptReader) and its live screen
 * (TerminalMirror — working, a question menu).
 *
 * Watches only sessions a Chat view is open on (or that have a queued send),
 * every POLL_MS: a stat of the transcript, and a screen read when the terminal
 * printed since the last one. A change bumps the session's revision and calls
 * `onChange`; the view then fetches the snapshot. Same snapshot for every
 * caller, so a phone page can get exactly what the desktop shows.
 */

const POLL_MS = 700
/**
 * How long a session nobody watches keeps what was read (the parsed transcript, the revision). A phone asks
 * for the conversation before its socket subscribes: dropped at once, the subscription started over — the
 * transcript read from the start again and a «changed» sent for nothing, so the phone fetched the whole
 * conversation twice on every open (fb-1110 91e1b27e · 1e556f10: 2 requests × 822 KB on a 16 MB transcript).
 * Coming back to a session within it is no first read either.
 */
const IDLE_KEEP_MS = 30_000
/** Text sent while the agent works waits for this much quiet after the turn ends. */
const QUEUE_QUIET_MS = 1500
/** how long recentMentionedPaths keeps one reading for the thumbnails that ask together */
const RECENT_PATHS_MS = 3000
const MAX_TEXT_LENGTH = MAX_CHAT_TEXT_LENGTH
/** What the agent's terminal takes as "stop this turn" (Claude Code and Codex both print "esc to interrupt"). */
const INTERRUPT_KEY = '\x1b'
/**
 * OpenCode stops a turn on a second Esc: the first turns its busy row into `esc again to interrupt` (opencode
 * 1.18.15, recorded 2026-11-27). The second goes once the screen says so, or after this long.
 */
const OPENCODE_SECOND_ESC_MS = 1_000
const OPENCODE_SECOND_ESC_POLL_MS = 50
/** Between the keys of a card's answer, as the Control API spaces keys. */
const KEY_GAP_MS = 60
const ANSWER_HOLD_MS = 30_000
const ANSWER_WATCH_MS = 250

type AnsweredQuestion = { question: string; at: number; seenAt: number; watch?: ReturnType<typeof setInterval> }

/** A question's words and options — not which option is highlighted: the answer's own keys move that. */
function questionOf(menu: PromptMenu): string {
    return JSON.stringify([menu.dialog, menu.steps?.map((step) => step.label) ?? null])
}
/**
 * Before a card's Enter (or its typed answer) the screen must show the option it meant highlighted.
 * The agent draws a moved highlight a little after the key: read again every CONFIRM_POLL_MS until
 * it does, for at most CONFIRM_MS — then someone else's key moved it (F04) and Enter is not sent.
 */
const CONFIRM_MS = 1500
const CONFIRM_POLL_MS = 40
/** Claude writes a plan's file before it draws the approval; file times are coarser than the clock. */
const PLAN_WRITTEN_BEFORE_MS = 1000
/** `type` returned false: Enter was pressed (and retried) but the text is still in the agent's input box. */
const NOT_SUBMITTED: ChatSendResult = {
    status: 'rejected',
    reason: 'not_submitted',
    message: 'The message is in the terminal input line but was not submitted. Press Enter there, or clear it.'
}
const ASKED_BEFORE_SUBMIT = {
    status: 'rejected',
    reason: 'not_submitted',
    message: 'The message was typed, but a question came up in the terminal before it was sent. Answer the question first, then look at the terminal input line: press Enter there if the message is still in it, or clear it.'
} as const satisfies ChatSendResult
const NOT_TAKING_INPUT = 'The terminal is not taking input right now. Look at it, then try again.'
/** A phone device disconnected (or the phone switched off) while its request waited (F02). */
const REVOKED = {
    status: 'rejected',
    reason: 'revoked',
    message: 'This device was disconnected from the Mac.'
} as const
const WINDOW_OPEN: ChatSendResult = { status: 'rejected', reason: 'no_input_line', message: OPENCODE_WINDOW_OPEN }
const QUEUE_PAUSED = { reason: 'terminal_used', message: 'Someone used the terminal when its turn came. Look at which conversation is open there, then press Send now.' }
const CHANGED_AFTER_TYPING = 'The conversation changed. Your text may still be in the terminal input box.'
export type NoticeRetry = (active: () => boolean) => Promise<'sent' | 'unknown' | 'wait' | 'stop'>
export interface NoticeDraft {
    program: string
    quietMs: number
    chatIdle(): boolean
    retry?: NoticeRetry
}
export type NoticeAttempt = { status: 'sent' } | { status: 'left'; retry?: NoticeRetry } | { status: 'unknown' } | { status: 'gone' } | { status: 'waiting'; reason: NoticeWaitReason }

/** The shell, started moments ago, is in front of a session with a conversation to resume: the app is restoring it. */
const NO_AGENT_YET: ChatSendResult = {
    status: 'rejected',
    reason: 'no_agent',
    message: 'The agent is not running yet — if the app just restarted it is still starting. Send again in a moment; your message stays here. (Typed now, it would go to the shell.)'
}
/** An agent that started this recently and shows no input line yet is still drawing its screen (restored, resumed): the wording of the refusal. */
const AGENT_STARTING_SECONDS = 20
const AGENT_STARTING = {
    status: 'rejected',
    reason: 'agent_starting',
    message: 'The agent is still starting — its input line is not on screen yet. Send again in a moment; your message stays here.'
} as const satisfies ChatSendResult
/** Claude or Codex in front, its input line not on screen and the program not fresh: a screen this app cannot read. */
const NO_INPUT_LINE = {
    status: 'rejected',
    reason: 'no_input_line',
    message: "The agent's input line is not on screen, so the message cannot be typed safely. Open the Terminal to see what it shows; your message stays here."
} as const satisfies ChatSendResult
/** What the terminal shows is not what this app reads: the same refusal, for the same step — look in the Terminal. */
const SCREEN_BEHIND = {
    status: 'rejected',
    reason: 'no_input_line',
    message: "This app's copy of the screen has not caught up with the terminal, so nothing was typed. Open the Terminal and go on there; your message stays here."
} as const satisfies ChatSendResult
const NOT_ANSWERED_BEHIND = "This app's copy of the screen has not caught up with the terminal, so this question may not be the one there now. Open the Terminal and answer it there."
const KEYS_GOING_IN = 'Another program was pressing keys in this terminal, so your answer was not sent. Look at the question before you answer.'
const ANSWER_CUT_SHORT = "Part of this answer went to the terminal, then this app's copy of the screen stopped following it, so the rest was not sent. Open the Terminal and finish the answer there."
const TERMINAL_REPLACED = "This session's terminal was replaced by a new one, so nothing more was typed. Look at it again."
const WAITS_IN_NEW_TERMINAL = "This session's terminal was replaced by a new one. The message waits for the agent there."
const NO_AGENT: ChatSendResult = {
    status: 'rejected',
    reason: 'no_agent',
    message: 'The agent in this session is not running, so the message would go to the shell. Start it in the terminal first.'
}

/**
 * Who sends from outside this Mac: the queue `origin` (a phone's `device:<id>` / `tailscale:<login>`)
 * and whether it may still type. A phone's access is judged when its request arrives, but the
 * service waits — flushes, the program in front, the session's lane, the queue — and the device
 * can be disconnected meanwhile. `allowed` is asked again right before any key goes (ovis
 * composer.ts:273,335,632 re-authorize between async steps). A bare string is an origin that
 * cannot lose access.
 */
export interface ChatSender {
    origin: string
    allowed(): boolean
}

type From = string | ChatSender | undefined

export interface ConversationSessionInfo {
    cwd?: string
    cliSessionId?: string
    cliToolName?: string
    /** the session's saved start command (Fork keeps the person's alias and options) */
    cliCommand?: string
    /** Claude's configuration folder, when the session's is not the app's own */
    claudeConfigDir?: string
    /** the sidebar name (Fork names the new session after it) */
    name?: string
    /**
     * Runs on another machine (decision 0018): its transcript is a copy here, its paths are the host's.
     * Reading, sending and Stop work as for any session; what would act on this Mac does not —
     * Reply in thread (a local resume), this Mac's skills in `/`, file links and the phone's file reads.
     */
    remoteHost?: string
    /** The bot this session is (TerminalSession.bot): its preamble is shown as a mark, not as words. */
    bot?: string
}

/** What «Fork into a new session» asks main to open (ControlApiService.openFork). */
export interface ForkOpenInput {
    parentId: string
    /** The verified reply in the parent's transcript, shared by every fork entry point. */
    anchor: SessionRelationAnchor
    agent: ConversationAgent
    name: string
    /** typed into the new terminal's shell */
    command: string
    /** the start command the new session keeps for its own restart */
    cliCommand: string
    /** typed into the agent once it is up; '' for none */
    prompt: string
    /** `codex fork` is not a start the app recognizes by itself: main watches for the new conversation */
    watchCodex: boolean
    /** asked again before the first message is typed (a phone can be disconnected meanwhile) */
    allowed?: () => boolean
    /** an AI asked through the Control API: the new session is marked AI-driven, as one `open_session` made */
    aiClient?: string
    /**
     * Called with the new session's id as soon as it exists, before the agent starts (up to a minute) and the first
     * message is typed: what the thread's Chat sends meanwhile must not carry the brief that message already has.
     */
    onOpened?(sessionId: string): void
}

export interface ForkOpenResult {
    sessionId: string
    name: string
    messageSent: boolean
    /** Given with the start command and not in yet: it goes in by itself. */
    messagePending?: true
    messageUnsent?: true
    note?: string
}

export interface ConversationMirror {
    screen(id: string): string[]
    /** `false`, and only that: the screen is behind the terminal (TerminalMirror.flush), and nothing may be typed by it. */
    flush(id: string): Promise<boolean | void>
    isBehind?(id: string): boolean
    lastOutputAt(id: string): number
    /** TerminalMirror.lastScreenChangeAt; lastOutputAt without it, or when it cannot tell (null) */
    lastScreenChangeAt?(id: string): number | null
    /** TerminalMirror.outputCount — what refreshScreen compares; lastOutputAt without it */
    outputCount?(id: string): number
    /** how often a reconnect brought another screen, which is no output */
    snapshotVersion?(id: string): number
    /** TerminalMirror.onParsed — without it an answered question is looked for every ANSWER_WATCH_MS */
    onParsed?(listener: (id: string) => void): () => void
    hasExited(id: string): boolean
    showsAwaitingInput(id: string): boolean
    /** TerminalMirror.asksQuestion — the Chat's own, stricter test; showsAwaitingInput without it */
    asksQuestion?(id: string): boolean
    inputBox(id: string): { typed: string; typedWithCuts?: string; suggestion?: string; clipped?: boolean; hiddenAbove?: boolean; typedRows?: number; boxRows?: number } | null
    /** TerminalMirror.codexInput — Codex's `›` line; Codex has no box for inputBox to read. */
    codexInput(id: string): { typed: string; typedWithCuts?: string; suggestion?: string; clipped?: boolean; typedRows?: number } | null
    opencodePrompt?(id: string, session: string): OpenCodeFrame | null
    opencodeWindow?(id: string): boolean
    opencodeInput?(id: string): { typed: string; typedWithCuts?: string; suggestion?: string; clipped?: boolean; typedRows?: number } | null
}

export type TurnEnd = NonNullable<ConversationTurn['done']> & { client?: string }

/** Words the Control API is typing into an empty input, and whether the person has typed nothing since. */
export interface WordsGoingIn { words: string; isUntouched(): boolean }

export interface ConversationServiceDeps {
    session(id: string): ConversationSessionInfo | null
    /** The bot of another Mac whose session this is (shown here by 0024 slice 3b): its Chat shows the words without the preamble. */
    remoteBotName?(id: string): string | undefined
    reader: TranscriptReader
    mirror: ConversationMirror
    /** where the session's Claude Code keeps its plan files on this Mac */
    planFolder?(id: string): string
    /** the conversation of the Claude running in the session's terminal, when it is known to be one */
    liveConversation?(id: string): string | null
    hasTerminal(id: string): boolean
    /** the terminal host took the session's shell down and Enter there starts a new one (TerminalManager) */
    awaitsNewShell?(id: string): boolean
    /** false: the terminal did not take it */
    writeInput(id: string, data: string): boolean | void
    /** ControlApiService.typing */
    typing?: Map<string, 'card' | 'keys' | WordsGoingIn>
    /** ControlApiService.cardAnsweredAt */
    cardAnsweredAt?: Map<string, number>
    /** TerminalManager.attachedPty: the terminal the session has now, compared with the one a request came for. */
    attachedPty?(id: string): unknown
    /**
     * Why keys must not go to this terminal now, or null — a remote session (decision 0018) whose
     * connection is not up: what is typed then reaches this Mac's launcher, not the host (review).
     */
    inputRefusal?(id: string): string | null
    /**
     * ControlApiService.typeForChat — throws ControlApiError (409 awaiting_input …). `allowed`: asked
     * before the text and before each Enter; false throws `revoked` (F02). `agent`: whose input to read when the
     * session has no stored `cliToolName` yet. `botPreamble`: a bot session's message, which carries the preamble while
     * the session owes it (ControlApiService decides, in its typing lane); `otherwise` is typed instead when it does not.
     * `pty`: the terminal it is for, refused `disconnected` in any other.
     * `received`: when it was sent, before the checks made here, and the conversation open then.
     */
    type(id: string, text: string, allowed?: () => boolean, agent?: ChatAgent, options?: { botPreamble?: boolean; otherwise?: string; pty?: unknown; appLine?: boolean; noticeSince?: number; noticeDraft?: NoticeDraft; received?: Received; allowedBeforeWrite?: () => boolean }): Promise<boolean>
    /**
     * Which program the terminal's shell runs now (its child processes), null when only the shell is
     * there. A queued message goes only to the program it was queued for: once the agent exits, its
     * text would be a shell command. Without it (tests of other parts) messages are not bound.
     */
    agentProcess?(id: string): Promise<string | null>
    /** Seconds since the program in front (`agentProcess`'s process group) started, or null when `ps` cannot tell. */
    agentAgeSeconds?(id: string, group: string): Promise<number | null>
    /** Seconds since the terminal's shell started, or null when it cannot be read. */
    shellAgeSeconds?(id: string): Promise<number | null>
    onChange(sessionId: string, revision: number): void
    /** ConversationSnapshot.catchingUpWith */
    catchingUpWith?(id: string): string | undefined
    /** The `/` commands an agent offers in a folder (chatCommands.ts). */
    listCommands?(agent: CommandAgent, cwd: string | undefined, claudeHome?: string): ChatCommand[] | Promise<ChatCommand[]>
    /**
     * A remote session's host skills and command files (RemoteCommands): read there over ssh, kept 10 minutes;
     * `unavailable` when the host did not answer. `cached` is what was read last, without asking (null: never).
     */
    remoteCommands?: {
        read(sessionId: string): Promise<{ commands: ChatCommand[]; unavailable?: string }>
        cached(sessionId: string): ChatCommand[]
        /** Which list that is (ConversationSnapshot.commandsKey). */
        key?(sessionId: string): string | undefined
        /** How long the menu waits for the host before it answers with what it has (tests: shorter). */
        waitMs?: number
    }
    /** The Mac's home folder, for `~/` paths in the chat. */
    home?: string
    /** the chat's attachments folder (chatAttachmentRoot); tests give their own */
    attachmentRoot?: string
    /** The shell's aliases (`cldy` → `claude …`), for the fork's start command. */
    resolveAlias?: AliasResolver
    /** Opens the fork's session (ControlApiService.openFork). Absent: Fork is refused. */
    openFork?(input: ForkOpenInput): Promise<ForkOpenResult>
    /** Tests shrink it; the app uses IDLE_KEEP_MS. */
    idleKeepMs?: number
    /** Tests shrink it; the app uses ANSWER_HOLD_MS. */
    answerHoldMs?: number
    /** The user turns the Control API typed, marked `via` (ApiInputLog.mark). Absent: none are marked. */
    markApiTurns?(sessionId: string, turns: ConversationTurn[], agent: ChatAgent): ConversationTurn[]
    hostApiInputsKnown?(sessionId: string): boolean | undefined
    retryHostApiInputs?(sessionId: string): void
    markApiTurnsForSnapshot?(sessionId: string, turns: ConversationTurn[], agent: ChatAgent): Promise<ConversationTurn[]>
    /**
     * When a session is a reply thread (an anchored fork — its relation's time), else null: its first message gets
     * the work-session brief (threadBrief.ts, fb-1204 a71d6af7). Absent: no session is a thread.
     */
    threadForkedAt?(sessionId: string): number | null
}

type ShownState = Pick<Watched, 'working' | 'inputShown' | 'retry' | 'screenMode' | 'background' | 'prompt' | 'suggestion'>

interface Watched {
    subscribers: number
    revision: number
    /** what was last reported, to tell a change */
    lastKey: string
    lastScreenAt: number
    snapshotVersion?: number
    /** what views show in place of the fields here, from a screen only a reconnect brought */
    reshown?: ShownState
    /** the conversation's length and last turn at the last read: a record can grow without either changing */
    lastTurn?: string
    /** whose plan file that read could take */
    liveConversation?: string | null
    /** the last read was of a screen older than the terminal's */
    behind?: boolean
    shownKey?: string
    shownChangedAt?: number
    working: boolean
    /** ConversationSnapshot.inputShown */
    inputShown?: boolean
    /** the terminal's program ended, and how (ConversationSnapshot.exited) */
    exited?: 'shell' | 'host' | 'resumable'
    /** ConversationSnapshot.catchingUpWith */
    catchingUpWith?: string
    /** the agent retries its API request inside the turn (ConversationSnapshot.retry), or null */
    retry?: AgentRetry | null
    /** the mode the screen shows under the input box; null: it shows none */
    screenMode: string | null
    /** background shells and agents the screen counts (screenBackground), or null */
    background?: { shells: number; agents: number } | null
    prompt: PromptMenu | null
    /** the file of the plan on screen that is longer than it: another one while these rows are still its own was written over */
    cutPlan?: string
    /** Claude's dim next-prompt suggestion the box may show (chatSuggestion), or null */
    suggestion?: string | null
    queue: QueueItem[]
    sentFromQueue?: ConversationSnapshot['sentFromQueue']
    sentConversation?: string
    caughtUpAt?: number
    /** what keeps the queue's first message from going while the agent is idle (ConversationSnapshot.queueHeld) */
    queueHeld?: { reason: string; message: string }
    sending: boolean
    /** a timed look at it is under way (pollRound) */
    polling?: boolean
    /** the last queued message typed that only the terminal can show (ConversationSnapshot.terminalOpened) */
    terminalOpened: { id: string; command: string } | null
    /** set while nobody watches: lets the entry go when it fires (dropIfIdle) */
    idleTimer?: NodeJS.Timeout
}

/**
 * A queued message and what it is bound to: the agent program in front when it was queued, and who
 * sent it (`origin`: a phone's `device:<id>` / `tailscale:<login>`; none from this Mac) — a device
 * disconnected or the phone turned off drops its messages (`dropQueuedFrom`).
 */
interface QueueItem extends QueuedMessage {
    process: string | null
    origin?: string
    /** the sender may still type (ChatSender) — asked again when the queue gets to it */
    allowed?: () => boolean
    /**
     * The conversation it was written in (the session's `cliSessionId` then). The same agent process
     * can move to another one (`/resume`, `/clear`) — the message is not for that one (F03).
     */
    conversation: string | null
    /** the terminal it was written for: in another one it waits until the agent's input line is on screen */
    pty?: unknown
    /** It waited as someone used the terminal, so another conversation may be open. First in the queue it stops the queue, until the person sends one by Send now. */
    paused?: boolean
}

/** A «Not sent» row and who sent it (a phone's rows go when it disconnects, as its queue does). */
interface UnsentItem extends UnsentMessage {
    origin?: string
    allowed?: () => boolean
    /** not_submitted: what the input box showed of it then — its first words, and how many paste placeholders */
    box?: { head: string; placeholders: number }
    /** reads in a row that found it gone from the box (two flip it to left_input — one may land mid-redraw) */
    goneReads?: number
}

/** What a «Not sent» row says, by why it did not go. */
const UNSENT_MESSAGES: Record<UnsentMessage['reason'], string> = {
    not_submitted: 'Typed into the terminal but not submitted — it is still in the terminal input line. Press Enter there to send it, or clear it there and use Edit.',
    not_known: 'Typed, but whether it went in is not known. Look at the terminal itself.',
    left_input: 'It is no longer in the terminal input line — sent from there, or cleared. Check the conversation; Edit brings it back if it was cleared.',
    no_agent: 'Not sent: the agent it was written for is no longer running.',
    conversation_changed: 'Not sent: the agent moved to another conversation (/resume or /clear).',
    exited: 'Not sent: the shell in this session exited.',
    failed: 'Not sent.'
}
const CONVERSATION_CHANGED = { status: 'rejected', reason: 'conversation_changed', message: UNSENT_MESSAGES.conversation_changed } as const

let queueSequence = 0
/** «Not sent» rows kept per session at most (the oldest go first) */
const UNSENT_MAX = 50
/** how much of a message's start marks it in the input box (ControlApiService.confirmSubmitted reads as much) */
const BOX_HEAD_CHARS = 16
/** Retry reads the box twice this far apart before it believes the words left it */
const RETRY_RECHECK_MS = 250
const PASTE_PLACEHOLDERS = /\[Pasted text #\d+[^\]]*\]/g

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type ExpandedOutput = { named: Set<string>; agyDigest?: string }

function outputDigest(output: string): string {
    return createHash('sha256').update(output).digest('hex')
}

export class ConversationService {
    private readonly workMarks = new Map<string, number>()
    private readonly workResults = new Map<string, {
        version: string
        ancestors: string[]
        attribution?: { known: boolean | undefined; marks: number | undefined }
        pending?: WorkRead
        result: Promise<Pick<ConversationSnapshot, 'turns' | 'work' | 'totalTurns' | 'truncated'> | null>
    }>()
    private readonly watched = new Map<string, Watched>()
    private readonly backgroundReader = new BackgroundTaskReader()
    /**
     * One lane per session for everything that writes keys (sends, Send now, the queue, card
     * answers, Stop): the next waits until the last is typed, and checks the screen again then.
     * Two devices answering one card at once otherwise read the same highlight and both press ↓.
     * After ovis server/core/input.ts (createInputLane).
     */
    private readonly lanes = new Map<string, Promise<void>>()
    /** The terminal the work in a session's lane was asked for: nothing of it is typed into another one. */
    private readonly lanePtys = new Map<string, unknown>()
    /**
     * The question last answered per session. Until the screen is seen without it, the same question
     * on screen is the one already answered — output above the dialog (a background agent's row, a
     * spinner) is not a new question. Held ANSWER_HOLD_MS at most: keys the agent never took.
     */
    private readonly lastAnswer = new Map<string, AnsweredQuestion>()
    /**
     * Paths in tool outputs read whole, by session and output: links on the page that the turns do not hold. They
     * count only while that tool is in the chat — a `/resume` or a rewind takes it away, and its links with it.
     */
    private readonly wholeOutputPaths = new Map<string, Map<string, ExpandedOutput>>()
    private readonly recentPaths = new Map<string, { at: number; paths: Promise<{ paths: ReadonlySet<string>; cwd?: string }> }>()
    /**
     * Queued messages that did not go when their turn came (019248e1), per session: kept apart from `watched`
     * so they outlive a closed view, until Retry or ✕ (or the session closes). Never typed again on their own.
     */
    private readonly unsent = new Map<string, UnsentItem[]>()
    private readonly sends = new Set<{ sessionId: string }>()
    /**
     * Threads whose first message went with the brief while this app runs (fb-1204 a71d6af7): a second message sent
     * before the agent records the first must not get it again. After a restart the transcript says it (`needsBrief`).
     */
    private readonly briefedThreads = new Set<string>()
    private timer: NodeJS.Timeout | null = null

    // Equal words can come back in a second tool request. Once a card leaves the
    // screen, a new copy must not accept a click still in flight from the first.
    private readonly openCodeDialogs = new Map<string, { dialog: string; serial: number }>()
    private openCodeSerial = 0

    constructor(private readonly deps: ConversationServiceDeps) {
        deps.mirror.onParsed?.((id) => {
            if (this.openCodeDialogs.has(id)) this.openCodeFrame(id)
            if (this.lastAnswer.has(id)) this.lookForAnsweredQuestion(id)
        })
    }

    subscribe(sessionId: string): void {
        const entry = this.entry(sessionId)
        entry.subscribers += 1
        if (entry.idleTimer) clearTimeout(entry.idleTimer)
        entry.idleTimer = undefined
        this.ensureTimer()
    }

    /**
     * Something the turns are read with changed outside the record (ApiInputLog noted a message the API typed): the
     * record may have been read and published before the note — tell whoever watches to read again, or the `via`
     * mark waits for the next record (an echo that came back at once left the bubble unmarked for good).
     */
    marksChanged(sessionId: string): void {
        this.workMarks.set(sessionId, (this.workMarks.get(sessionId) ?? 0) + 1)
        if (!this.workResults.get(sessionId)?.pending) this.workResults.delete(sessionId)
        const entry = this.watched.get(sessionId)
        if (entry) this.bump(sessionId, entry)
    }

    /** A Chat of it is open, on this Mac or a phone. */
    isWatched(sessionId: string): boolean {
        return (this.watched.get(sessionId)?.subscribers ?? 0) > 0
    }

    unsubscribe(sessionId: string): void {
        const entry = this.watched.get(sessionId)
        if (!entry) return
        entry.subscribers = Math.max(0, entry.subscribers - 1)
        this.dropIfIdle(sessionId, entry)
    }

    /** Runs `work` after the session's earlier writes are done. */
    private inLane<T>(sessionId: string, work: () => Promise<T>, pty = this.deps.attachedPty?.(sessionId)): Promise<T> {
        const before = this.lanes.get(sessionId) ?? Promise.resolve()
        const run = before.then(() => {
            this.lanePtys.set(sessionId, pty)
            return work()
        }).finally(() => this.lanePtys.delete(sessionId))
        const tail = run.then(
            () => undefined,
            () => undefined
        )
        this.lanes.set(sessionId, tail)
        void tail.then(() => {
            if (this.lanes.get(sessionId) === tail) this.lanes.delete(sessionId)
        })
        return run
    }

    /** Sessions with a message or an answer on its way into the terminal. */
    sendsUnderway(): string[] {
        return [...this.lanes.keys(), ...[...this.sends].map((send) => send.sessionId)]
    }

    /** Messages that wait for a turn to end or did not go, in all sessions. They are in memory only: a quit drops them. */
    messagesHeld(): number {
        return [...this.watched.values(), ...[...this.unsent.values()].map((queue) => ({ queue }))].reduce((sum, { queue }) => sum + queue.length, 0)
    }

    messagesLeft(sessionId: string): number {
        return (this.watched.get(sessionId)?.queue.length ?? 0) + Number(this.isTyping(sessionId)) + (this.unsent.get(sessionId)?.length ?? 0)
    }

    /** A message, or a line of the app, is on its way into the session right now. */
    isTyping(sessionId: string): boolean {
        return this.watched.get(sessionId)?.sending === true || [...this.sends].some((send) => send.sessionId === sessionId)
    }

    /** The session closed: forget it, queued text included. */
    forget(sessionId: string): void {
        this.workMarks.delete(sessionId)
        this.workResults.delete(sessionId)
        const idleTimer = this.watched.get(sessionId)?.idleTimer
        if (idleTimer) clearTimeout(idleTimer)
        this.watched.delete(sessionId)
        this.unsent.delete(sessionId)
        this.briefedThreads.delete(sessionId)
        this.openCodeDialogs.delete(sessionId)
        this.letAnswerGo(sessionId)
        this.wholeOutputPaths.delete(sessionId)
        this.recentPaths.delete(sessionId)
        this.deps.reader.forget(sessionId)
    }

    /** `ConversationSnapshot.draftTarget` without reading the conversation. */
    draftTargetOf(sessionId: string): string | undefined {
        return draftTarget(sessionId, this.deps.session(sessionId))
    }

    hasQueuedWork(sessionId: string): boolean {
        const entry = this.watched.get(sessionId)
        return !!entry && (entry.queue.length > 0 || entry.sending)
    }

    lastTurnDone(sessionId: string): TurnEnd | undefined {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.cliSessionId || !agent) return undefined
        try {
            const turns = this.deps.reader.statusTurns(sessionId, agent, info.cliSessionId, info.cwd)
            const last = turns?.at(-1)
            if (!turns || !last?.done?.noReply || !this.deps.markApiTurns) return last?.done
            // Match the whole tail as Chat does so repeated prompts consume their own entries in order.
            const marked = this.deps.markApiTurns(sessionId, turns, agent)
            const prompt = marked.at(last.role === 'assistant' ? -2 : -1)
            return { ...last.done, client: prompt?.via?.client }
        } catch {
            return undefined
        }
    }

    workCopyVersion(sessionId: string, id: string): string {
        return JSON.stringify([this.deps.reader.copyVersion(sessionId, id), this.deps.catchingUpWith?.(sessionId), !!this.deps.hostApiInputsKnown?.(sessionId), this.workMarks.get(sessionId)])
    }

    private async markedTurns(sessionId: string, info: ConversationSessionInfo, agent: ChatAgent, turns: ConversationTurn[]) {
        const marked = this.deps.markApiTurnsForSnapshot
            ? await this.deps.markApiTurnsForSnapshot(sessionId, turns, agent)
            : this.deps.markApiTurns?.(sessionId, turns, agent) ?? turns
        return this.turnsAsShown(sessionId, info, marked)
    }

    private workInfo(turns: ConversationTurn[], truncated: boolean, behind: boolean, known: boolean | undefined) {
        const work = workTurnInfo(turns, behind || !known, truncated)
        if (known === false) work.senderPending = true
        return work
    }

    private async workResult(sessionId: string, agent: ChatAgent, id: string, info: ConversationSessionInfo, behind: boolean) {
        const reader = this.deps.reader
        const versionOf = (ancestors: string[]) => {
            const stamp = reader.workVersion(sessionId, agent, id, info.cwd, ancestors)
            return stamp && JSON.stringify([stamp, info.remoteHost, info.bot, behind])
        }
        const old = this.workResults.get(sessionId)
        const version = versionOf(old?.ancestors ?? [])
        const senderKnown = () => !info.remoteHost || this.deps.hostApiInputsKnown?.(sessionId)
        if (old && version === old.version) {
            const saved = old.attribution
            if (!saved) return old.result
            if (saved.known === senderKnown() && saved.marks === this.workMarks.get(sessionId)) {
                if (saved.known === false) this.deps.retryHostApiInputs?.(sessionId)
                return old.result
            }
        }
        const pending = old && version === old.version ? old.pending : undefined
        this.workResults.delete(sessionId)
        const load = async () => {
            await new Promise<void>(resolve => setImmediate(resolve))
            const reads = reader.workReads(sessionId, agent, id, info.cwd)
            let read = pending ?? (await reads.next()).value
            while (read) {
                const depth = read.complete ? 'enough' : workTailDepth(read.turns)
                if (depth !== 'enough') {
                    read = (await reads.next(depth)).value
                    continue
                }
                const all = await this.markedTurns(sessionId, info, agent, read.turns)
                if (!read.complete && !completeWorkTail(all)) {
                    read = (await reads.next('full')).value
                    continue
                }
                const current = this.workResults.get(sessionId)
                const known = senderKnown()
                if (current?.result === result) {
                    if ((read.ancestors.length || current.ancestors.length) && versionOf(current.ancestors) === version) {
                        current.ancestors = read.ancestors
                        current.version = versionOf(read.ancestors) ?? ''
                    }
                    current.attribution = { known, marks: this.workMarks.get(sessionId) }
                    if (known === false && read.complete && read.turns.length <= WORK_TURN_LIMIT) current.pending = read
                }
                return { turns: all.slice(-WORK_TURN_LIMIT), totalTurns: all.length, truncated: read.truncated, work: this.workInfo(all, read.truncated, behind, known) }
            }
            if (this.workResults.get(sessionId)?.result === result) this.workResults.delete(sessionId)
            return null
        }
        const result = load()
        if (version) this.workResults.set(sessionId, { version, ancestors: old?.ancestors ?? [], result })
        try {
            return await result
        } catch (error) {
            if (this.workResults.get(sessionId)?.result === result) this.workResults.delete(sessionId)
            throw error
        }
    }

    async getConversation(sessionId: string, limit = CHAT_TURN_LIMIT, readOptions?: ConversationReadOptions | number): Promise<ConversationSnapshot> {
        const before = typeof readOptions === 'number' ? readOptions : undefined
        const options = typeof readOptions === 'object' ? readOptions : undefined
        const entry = this.entry(sessionId)
        const screenChanged = await this.refreshScreen(sessionId, entry)
        const shown = entry.reshown ?? entry
        const info = this.deps.session(sessionId)
        const forWork = options?.work === true
        if (entry.sentFromQueue?.length) {
            if (entry.sentConversation && entry.sentConversation !== info?.cliSessionId) entry.sentFromQueue = undefined
            else entry.sentConversation = info?.cliSessionId
            this.noteState(sessionId, entry)
        } else if (forWork && info?.remoteHost) this.noteState(sessionId, entry)
        const base = {
            ...(forWork ? { work: { unknown: true, asks: false } } : {}),
            sessionId,
            draftTarget: draftTarget(sessionId, info),
            commandsKey: this.commandsKey(sessionId, info),
            ...(info?.name ? { sessionName: info.name } : {}),
            ...(info?.remoteHost ? { remoteHost: info.remoteHost } : {}),
            ...(entry.catchingUpWith ? { catchingUpWith: entry.catchingUpWith } : {}),
            ...(info?.cwd ? { cwd: info.cwd } : {}),
            // `~/` in a remote session's chat is the host's home, not this Mac's
            ...(this.deps.home && !info?.remoteHost ? { home: this.deps.home } : {}),
            working: shown.working,
            ...(shown.inputShown ? { inputShown: true } : {}),
            ...(entry.exited ? { exited: entry.exited } : {}),
            ...(shown.retry ? { retry: shown.retry } : {}),
            prompt: shown.prompt,
            suggestion: shown.suggestion ?? null,
            ...(info?.remoteHost && entry.sentFromQueue?.length ? { sentFromQueue: entry.sentFromQueue } : {}),
            queued: entry.queue.map(({ id, text }) => ({ id, text })),
            ...(entry.queue[0]?.paused ? { queueHeld: QUEUE_PAUSED } : entry.queueHeld && entry.queue.length > 0 ? { queueHeld: entry.queueHeld } : {}),
            unsent: (this.unsent.get(sessionId) ?? []).map(({ id, text, reason, message }) => ({ id, text, reason, message })),
            revision: entry.revision,
            meta: null,
            terminalOpened: entry.terminalOpened
        }
        const agent = agentOf(info)
        if (!info?.cliSessionId || agent === null) {
            this.workResults.delete(sessionId)
            this.dropIfIdle(sessionId, entry)
            // the agent runs and its file comes with the first message (Codex writes its rollout then):
            // nothing is wrong — the chat says «no conversation yet» and takes that first message
            return { ...base, agent, unavailable: agent === null ? 'no-conversation' : 'not-found', turns: [], totalTurns: 0, truncated: false }
        }
        try {
            if (forWork && limit <= WORK_TURN_LIMIT && this.idle(entry) && !base.sentFromQueue && typeof this.deps.reader.workReads === 'function') {
                const result = await this.workResult(sessionId, agent, info.cliSessionId, info, !!entry.catchingUpWith)
                this.dropIfIdle(sessionId, entry)
                if (!result) return { ...base, agent, conversationId: info.cliSessionId, unavailable: 'not-found', turns: [], totalTurns: 0, truncated: false }
                return { ...base, agent, conversationId: info.cliSessionId, ...result, turns: result.turns.slice(-Math.max(1, limit)) }
            }
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd, newTurn => !screenChanged && (forWork || newTurn))
            this.dropIfIdle(sessionId, entry)
            base.revision = entry.revision
            if (read === null) return { ...base, agent, conversationId: info.cliSessionId, unavailable: 'not-found', turns: [], totalTurns: 0, truncated: false }
            const all = await this.markedTurns(sessionId, info, agent, read.turns)
            if (base.sentFromQueue) {
                const recent = all.slice(-CHAT_TURN_LIMIT)
                const remaining = base.sentFromQueue.filter(message => !recent.some(turn =>
                    turn.role === 'user' && (!turn.ts || Date.parse(turn.ts) >= message.at - 10_000) &&
                    turn.parts.some(part => part.kind === 'text' && part.text.trim() === message.text.trim())))
                if (entry.sentFromQueue === base.sentFromQueue) entry.sentFromQueue = remaining
                base.sentFromQueue = remaining
            }
            if (forWork) {
                const known = !info.remoteHost || this.deps.hostApiInputsKnown?.(sessionId)
                base.work = this.workInfo(all, read.truncated, !!entry.catchingUpWith, known)
            }
            const end = before ?? all.length
            const turns = all.slice(Math.max(0, end - Math.max(1, Math.min(limit, CHAT_TURN_MAX))), end)
            // the screen follows shift+tab at once; the record only names the mode of the last prompt
            const screenMeta = agent === 'claude' ? { ...(shown.screenMode ? { mode: shown.screenMode } : {}), ...(shown.background ? { background: shown.background } : {}) } : {}
            const meta = Object.keys(screenMeta).length > 0 ? { ...(read.meta ?? { model: null, effort: null }), ...screenMeta } : read.meta
            return { ...base, agent, conversationId: info.cliSessionId, turns, totalTurns: read.turns.length, truncated: read.truncated, meta }
        } catch (error) {
            console.error('[conversation] read failed', sessionId, error)
            this.dropIfIdle(sessionId, entry)
            // deleted while it was being followed: gone, as it would be on a first read
            const deleted = (error as NodeJS.ErrnoException).code === 'ENOENT'
            return { ...base, agent, conversationId: info.cliSessionId, unavailable: deleted ? 'not-found' : 'read-failed', turns: [], totalTurns: 0, truncated: false }
        }
    }

    private turnsAsShown(sessionId: string, info: ConversationSessionInfo, turns: ConversationTurn[]): ConversationTurn[] {
        // a thread's first message shows the person's words: what the renderer compares with what it sent (fb-1204 a71d6af7)
        const briefed = stripThreadBrief(turns)
        const botName = info.bot ?? this.deps.remoteBotName?.(sessionId)
        return botName ? stripBotPreamble(briefed, botName) : briefed
    }

    turnsToStar(sessionId: string, conversationId: string): { agent: ChatAgent; read: ReadTurns } | null {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.cliSessionId || agent === null || info.cliSessionId !== conversationId) return null
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            if (!read) return null
            const marked = this.deps.markApiTurns?.(sessionId, read.turns, agent) ?? read.turns
            const turns = this.turnsAsShown(sessionId, info, marked)
            return { agent, read: { turns, totalTurns: turns.length, truncated: read.truncated } }
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /** The conversation a star was pressed in, read again here: null when another message is at that place now. */
    turnToStar(sessionId: string, ref: StarTurnRef): { agent: ChatAgent; read: ReadTurns } | null {
        const found = this.turnsToStar(sessionId, ref.conversationId)
        const turn = found?.read.turns[ref.turnIndex]
        if (!found || !turn || turn.role !== ref.role || turn.ts !== ref.turnTs) return null
        const wentOn = turn.role === 'assistant' && ref.turnIndex === found.read.turns.length - 1 && startsWithWords(turn, ref.words)
        return wentOn || sameWords(wordsOf(turn), ref.words) ? found : null
    }

    /**
     * The parent reply a thread branched from, quoted as its thread panel quotes it — for the
     * sidebar's Threads list. Empty when the conversation cannot be read or the reply is gone.
     */
    replyQuote(sessionId: string, anchor: SessionRelationAnchor): string {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.cliSessionId || agent === null) return ''
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            if (!read) return ''
            const reply = replyForThread({ turns: read.turns, totalTurns: read.turns.length, agent, truncated: read.truncated }, anchor)
            return reply ? replyQuote(reply) : ''
        } catch (error) {
            console.warn('[conversation] thread quote read failed', sessionId, error)
            return ''
        } finally {
            // a parent read only for its quote is let go like any unwatched chat
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * Whether the session's linked conversation holds a message from the person — the Getting
     * started checklist's last step. Reads the record only (no screen flush, unlike a Chat read).
     * Undefined when no conversation is linked or it cannot be read.
     */
    hasConversation(sessionId: string): boolean | undefined {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.cliSessionId || agent === null) return undefined
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            if (!read) return undefined
            return read.turns.some((turn) => turn.role === 'user')
        } catch (error) {
            console.warn('[conversation] getting-started read failed', sessionId, error)
            return undefined
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * A thread's reply count: the child's turns since the fork, as its thread panel shows them
     * (fb-1117 2c8bc2b5). Undefined when its conversation is not linked or cannot be read.
     */
    threadReplies(childId: string, forkedAt: number): number | undefined {
        const info = this.deps.session(childId)
        const agent = agentOf(info)
        if (agent === null || !info) return undefined
        // a fork whose conversation is not found yet has written nothing of its own
        if (!info.cliSessionId) return 0
        const entry = this.entry(childId)
        try {
            const read = this.readRecord(childId, agent, info.cliSessionId, info.cwd)
            if (!read) return undefined
            // what the thread panel shows: not the prompts Stop ended before an answer (609a81ef)
            // the API's messages marked as the panel's snapshot marks them (they are never a stopped prompt there)
            const marked = this.deps.markApiTurns ? this.deps.markApiTurns(childId, read.turns, agent) : read.turns
            return shownThreadTurnCount(turnsAfterFork(marked, forkedAt), agent === 'claude')
        } catch (error) {
            console.warn('[conversation] thread reply count read failed', childId, error)
            return undefined
        } finally {
            this.dropIfIdle(childId, entry)
        }
    }

    /**
     * Whether `text`, typed by the Chat into `sessionId` now, goes with the work-session brief in front (fb-1204
     * a71d6af7): the session is a reply thread, the text is not a `/` command or `!` line, the brief has not gone
     * this run, and the thread has no words of its own yet — its transcript since the fork (a Whole fork copies the
     * parent's records with their old times) holds no words of the person's (holdsOwnWords — a command echo is not). Unreadable: it gets the brief.
     */
    private needsBrief(sessionId: string, text: string): boolean {
        const forkedAt = this.deps.threadForkedAt?.(sessionId)
        if (forkedAt === null || forkedAt === undefined || this.briefedThreads.has(sessionId) || briefSkips(text)) return false
        if (text.length + withThreadBrief('').length > MAX_TEXT_LENGTH) return false
        const info = this.deps.session(sessionId)
        const agent = drivenAgentOf(info)
        if (!info || !agent) return false
        if (!info.cliSessionId) return true
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd, newTurn => newTurn)
            return !read || !turnsAfterFork(read.turns, forkedAt).some(holdsOwnWords)
        } catch (error) {
            console.warn('[conversation] thread brief read failed', sessionId, error)
            return true
        }
    }

    /** The linked conversation holds words of the person's written at or after `since` (a fork's copied turns are older). */
    spokeSince(sessionId: string, since: number): boolean {
        const info = this.deps.session(sessionId)
        const agent = drivenAgentOf(info)
        if (!info?.cliSessionId || !agent) return false
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            return Boolean(read?.turns.some((turn) => holdsOwnWords(turn) && turn.ts !== null && Date.parse(turn.ts) >= since))
        } catch (error) {
            console.warn('[conversation] first prompt read failed', sessionId, error)
            return false
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /** Whether the session's conversation holds words of the person's (a command echo is not) — a bot's owed preamble then goes unsent. */
    holdsPersonWords(sessionId: string): boolean {
        const info = this.deps.session(sessionId)
        const agent = drivenAgentOf(info)
        if (!info?.cliSessionId || !agent) return false
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            return Boolean(read && read.turns.some(holdsOwnWords))
        } catch (error) {
            console.warn('[conversation] person words read failed', sessionId, error)
            return false
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * The Chat's typing (send, Send now, the queue): `deps.type`, a thread's first message with the brief in front, a
     * bot session's with the preamble while it owes one — where the preamble goes, it stands in for the brief. A send
     * refused before its keys went (a question came up), or typed but not submitted, leaves the brief or the preamble
     * for the next one.
     */
    private async typeChat(sessionId: string, text: string, received: Received, allowed?: () => boolean): Promise<boolean> {
        const bot = Boolean(this.deps.session(sessionId)?.bot)
        const brief = this.needsBrief(sessionId, text)
        if (!bot && !brief) return this.typeOnce(sessionId, text, allowed, undefined, { received })
        if (brief) this.briefedThreads.add(sessionId)
        try {
            const submitted = bot
                ? await this.typeOnce(sessionId, text, allowed, undefined, { received, botPreamble: true, ...(brief ? { otherwise: withThreadBrief(text) } : {}) })
                : await this.typeOnce(sessionId, withThreadBrief(text), allowed, undefined, { received })
            // left in the box, not sent: emptied and sent again (Retry, a new message), it is still the first (PR #289 review)
            if (!submitted) this.briefedThreads.delete(sessionId)
            return submitted
        } catch (error) {
            this.briefedThreads.delete(sessionId)
            throw error
        }
    }

    /** False too when the text went in and its Enter was refused: it is in the terminal's input line, unless that terminal was replaced. */
    private async typeOnce(...[sessionId, text, allowed, agent, options]: Parameters<ConversationServiceDeps['type']>): Promise<boolean> {
        try {
            const current = agent ?? agentOf(this.deps.session(sessionId)) ?? undefined
            return await this.deps.type(sessionId, text, allowed, current, { ...options, pty: this.lanePtys.get(sessionId) })
        } catch (error) {
            if (wasTyped(error) && !['disconnected', 'revoked', OUTCOME_UNKNOWN_CODE].includes((error as { code?: string }).code ?? '')) return false
            throw error
        }
    }

    /**
     * «Fork into a new session» from one reply. The reply is read again here: the view's index and
     * time must still name the same agent turn, or the fork is refused (the conversation moved on, a
     * /clear). Nothing is typed into this session — the new one gets the command and the first message.
     */
    async fork(sessionId: string, request: ChatForkRequest, from?: From, options: { aiClient?: string } = {}): Promise<ChatForkResult> {
        const sender = senderOf(from)
        const info = this.deps.session(sessionId)
        if (!info) return { status: 'rejected', reason: 'unknown_session', message: 'This session no longer exists.' }
        if (info.remoteHost) return { status: 'rejected', reason: 'no_conversation', message: `Reply in thread is not available for a session on ${remoteHostLabel(info.remoteHost)} yet: the thread would start on this Mac.` }
        if (agentOf(info) === 'agy') return { status: 'rejected', reason: 'no_conversation', message: 'Antigravity conversations cannot be forked from the chat yet.' }
        if (agentOf(info) === 'opencode') return { status: 'rejected', reason: 'no_conversation', message: 'OpenCode conversations cannot be forked from the chat yet.' }
        const agent = drivenAgentOf(info)
        if (!agent || !info.cliSessionId || !this.deps.openFork) {
            return { status: 'rejected', reason: 'no_conversation', message: 'This session has no agent conversation to fork yet.' }
        }
        const message = typeof request?.message === 'string' ? request.message : ''
        if (message.length > MAX_TEXT_LENGTH) return { status: 'rejected', reason: 'too_large', message: `The message is limited to ${MAX_TEXT_LENGTH} characters.` }
        let turns
        let transcriptMode: string | null = null
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd, newTurn => newTurn)
            turns = read?.turns ?? null
            const recorded = read?.meta?.mode
            transcriptMode = recorded === null ? CLAUDE_DEFAULT_MODE : recorded ?? null
        } catch (error) {
            console.error('[conversation] fork read failed', sessionId, error)
            turns = null
        }
        if (!turns) return { status: 'rejected', reason: 'no_conversation', message: 'The conversation file could not be read, so there is nothing to fork from.' }
        // no place given (the Control API's default): the agent's latest reply
        const index = request?.turnIndex === undefined ? turns.map((item) => item.role).lastIndexOf('assistant') : request.turnIndex
        if (request?.turnIndex === undefined && index < 0) {
            return { status: 'rejected', reason: 'no_conversation', message: 'The agent has not answered in this conversation yet, so there is nothing to fork from.' }
        }
        const turn = Number.isInteger(index) ? turns[index] : undefined
        const tsGiven = request?.turnTs !== undefined && request.turnTs !== null
        if (!turn || turn.role !== 'assistant' || (tsGiven && turn.ts !== request.turnTs)) {
            return { status: 'rejected', reason: 'turn_changed', message: 'The conversation changed since this reply was shown. Look again and fork from it.' }
        }
        const scope = request.scope === 'excerpt' ? 'excerpt' : 'whole'
        const name = forkSessionName(info.name ?? '')
        const mode = agent === 'claude' ? await this.currentClaudeMode(sessionId, transcriptMode) : null
        const base = forkBaseCommand(agent, info.cliCommand, this.deps.resolveAlias)
        // the child keeps the mode it starts in for its own restart, like the rest of its start command
        const stored = withPermissionMode(base.stored, mode, this.deps.resolveAlias)
        let command: string
        try {
            command = scope === 'whole' ? forkCommand(agent, info.cliCommand, info.cliSessionId, this.deps.resolveAlias, mode, info.claudeConfigDir) : withPermissionMode(base.input, mode, this.deps.resolveAlias)
        } catch {
            return { status: 'rejected', reason: 'no_conversation', message: 'The linked conversation id cannot be forked.' }
        }
        const words = forkFirstMessage({ turns, turnIndex: index, agent, sourceName: info.name?.trim() || 'Session', scope, message, quote: request.quote === true })
        // the thread's first message says it does this reply itself (fb-1204 a71d6af7); a bare Whole sends none — its first Chat send will
        // (left off when it alone would take the message past the limit, as the Chat's send does)
        const briefed = words !== '' && !briefSkips(words) && withThreadBrief(words).length <= MAX_TEXT_LENGTH
        const prompt = briefed ? withThreadBrief(words) : words
        if (prompt.length > MAX_TEXT_LENGTH) return { status: 'rejected', reason: 'too_large', message: `The message is limited to ${MAX_TEXT_LENGTH} characters.` }
        if (sender && !sender.allowed()) return REVOKED
        try {
            const opened = await this.deps.openFork({
                parentId: sessionId,
                anchor: { turnTs: turn.ts, turnIndex: index },
                agent,
                name,
                command,
                cliCommand: stored,
                prompt,
                watchCodex: scope === 'whole' && agent === 'codex',
                // the first message carries the brief: a Chat send to the thread while it starts must not (PR #289 review)
                ...(briefed ? { onOpened: (id: string) => this.briefedThreads.add(id) } : {}),
                ...(sender ? { allowed: sender.allowed } : {}),
                ...(options.aiClient ? { aiClient: options.aiClient } : {})
            })
            // not submitted (left in the box, or never typed): the brief is the next Chat message's again
            if (briefed && !opened.messageSent && !opened.messagePending) this.briefedThreads.delete(opened.sessionId)
            return { status: 'forked', ...opened }
        } catch (error) {
            const code = (error as { code?: string }).code
            if (code === 'revoked') return REVOKED
            if (code === 'not_found') return { status: 'rejected', reason: 'unknown_session', message: 'This session no longer exists.' }
            console.error('[conversation] fork failed', sessionId, error)
            return { status: 'rejected', reason: 'failed', message: error instanceof Error ? error.message : String(error) }
        }
    }

    /**
     * The parent's permission mode now, as a `--permission-mode` value: the screen's mode row (what a
     * Shift+Tab switched to since the last prompt), else the transcript's last prompt. Null: not known —
     * the fork keeps the start command's own mode (fb-1117 d2b9bf31).
     */
    private async currentClaudeMode(sessionId: string, transcriptMode: string | null): Promise<string | null> {
        let screenMode: string | null = null
        if (this.deps.hasTerminal(sessionId) && !this.deps.mirror.hasExited(sessionId)) {
            const entry = this.entry(sessionId)
            try {
                await this.refreshScreen(sessionId, entry, true)
                screenMode = entry.screenMode
            } catch (error) {
                console.error('[conversation] fork mode read failed', sessionId, error)
            }
            this.dropIfIdle(sessionId, entry)
        }
        return claudePermissionMode(screenMode) ?? claudePermissionMode(transcriptMode)
    }

    /** `from`: who sends it, when not this Mac (ChatSender). */
    async send(sessionId: string, raw: string, from?: From, options: ChatSendOptions = {}): Promise<ChatSendResult> {
        const underway = { sessionId }
        this.sends.add(underway)
        try {
            return await this.sendNow(sessionId, raw, from, options)
        } finally {
            this.sends.delete(underway)
        }
    }

    private async sendNow(sessionId: string, raw: string, from: From | undefined, options: ChatSendOptions): Promise<ChatSendResult> {
        const received = this.received(sessionId)
        const sender = senderOf(from)
        const text = raw.replace(/\s+$/, '')
        if (!text.trim()) return { status: 'rejected', reason: 'empty', message: 'Nothing to send.' }
        if (text.length > MAX_TEXT_LENGTH) {
            return { status: 'rejected', reason: 'too_large', message: `Messages are limited to ${MAX_TEXT_LENGTH} characters.` }
        }
        const info = this.deps.session(sessionId)
        if (!info) return { status: 'rejected', reason: 'unknown_session', message: 'This session is gone.' }
        if (!this.deps.hasTerminal(sessionId)) return { status: 'rejected', reason: 'not_running', message: 'The terminal for this session is not running.' }
        if (this.deps.mirror.hasExited(sessionId)) return { status: 'rejected', reason: 'exited', message: 'The shell in this session has exited.' }

        // Refuse before the queue or a request to clear an existing terminal draft.
        if (agentOf(info) === 'opencode' && emptyOpenCodeShell(text)) {
            return { status: 'rejected', reason: 'empty', message: EMPTY_SHELL_MESSAGE }
        }
        const changed = (typed = false): ChatSendResult | null => {
            if (options.draftTarget === undefined) return null
            const currentTarget = draftTarget(sessionId, this.deps.session(sessionId)) ?? null
            return currentTarget === options.draftTarget ? null : {
                status: 'rejected', reason: 'conversation_changed', currentTarget,
                message: typed ? CHANGED_AFTER_TYPING : DRAFT_TARGET_CHANGED
            }
        }
        const mismatch = changed()
        if (mismatch) return mismatch
        const allowed = options.draftTarget === undefined ? sender?.allowed : () => (sender?.allowed() ?? true) && !changed()
        const entry = this.entry(sessionId)
        const pty = this.deps.attachedPty?.(sessionId)
        const id = `q${++queueSequence}`
        await this.refreshScreen(sessionId, entry, true)
        let blocked = this.blockedReason(sessionId, entry)
        if (blocked?.status === 'rejected' && blocked.reason === 'input_busy' && options.clearDraft !== undefined) {
            if (sender && !sender.allowed()) {
                this.dropIfIdle(sessionId, entry)
                return REVOKED
            }
            const expected = options.clearDraft
            blocked = await this.inLane(sessionId, async () => {
                if ((await this.agentInFront(sessionId)) === null) return NO_AGENT
                await this.refreshScreen(sessionId, entry, true)
                const now = this.blockedReason(sessionId, entry)
                if (now?.status !== 'rejected' || now.reason !== 'input_busy') return now
                if (sender && !sender.allowed()) return REVOKED
                return changed() ?? this.clearDraft(sessionId, entry, expected, now, allowed)
            }, pty)
        }
        if (blocked) {
            this.dropIfIdle(sessionId, entry)
            return blocked
        }
        const process = await this.agentInFront(sessionId)
        if (process === null) {
            this.dropIfIdle(sessionId, entry)
            return (await this.shellJustStarted(sessionId, info.cliSessionId)) ? NO_AGENT_YET : NO_AGENT
        }
        const unread = await this.noInputLine(sessionId, entry, process)
        if (unread) {
            this.dropIfIdle(sessionId, entry)
            return unread
        }
        // disconnected during the checks above: the revoke hook has already cleared this device's
        // queue, so what is put there now would outlive it
        if (sender && !sender.allowed()) {
            this.dropIfIdle(sessionId, entry)
            return REVOKED
        }
        const moved = changed()
        if (moved) {
            this.dropIfIdle(sessionId, entry)
            return moved
        }
        const queue = (place: 'push' | 'unshift' = 'push'): void => {
            entry.queue[place]({
                id,
                text,
                process: process === true ? null : process,
                conversation: info.cliSessionId ?? null,
                pty,
                ...(sender ? { origin: sender.origin, allowed: sender.allowed } : {})
            })
            this.bump(sessionId, entry)
            this.ensureTimer()
        }
        // what waits now was sent while this one was on its way: this one goes back in front of it
        const waitForNewTerminal = (): ChatSendResult => {
            queue('unshift')
            this.holdQueue(sessionId, entry, NO_INPUT_LINE)
            return { status: 'queued', notice: WAITS_IN_NEW_TERMINAL }
        }
        // working, others waiting, or another message still being typed: it waits its turn,
        // so two sends never type into the terminal at once
        if (entry.working || entry.queue.length > 0 || entry.sending) {
            queue()
            return { status: 'queued', ...(entry.queue[0]?.paused ? { notice: QUEUE_PAUSED.message } : {}) }
        }
        entry.sending = true
        return this.inLane(sessionId, async () => {
            try {
                if (sender && !sender.allowed()) return REVOKED
                if (this.replaced(sessionId)) return waitForNewTerminal()
                // a draft moved between the terminal and the Chat while this waited for the lane: look again
                await this.refreshScreen(sessionId, entry, true)
                const now = this.blockedReason(sessionId, entry)
                if (now) return now
                const different = changed()
                if (different) return different
                const submitted = await this.typeChat(sessionId, text, received, allowed)
                this.bump(sessionId, entry)
                return submitted ? ({ status: 'sent' } as ChatSendResult) : this.notSubmitted(sessionId)
            } catch (error) {
                if ((error as { code?: string }).code === OUTCOME_UNKNOWN_CODE) {
                    this.bump(sessionId, entry)
                    return { status: 'sent', notice: error instanceof Error ? error.message : String(error) }
                }
                if ((error as { code?: string }).code === 'revoked') {
                    if (sender && !sender.allowed()) return REVOKED
                    return changed(wasTyped(error)) ?? REVOKED
                }
                this.pauseIfUsed(sessionId, entry, error)
                return this.keptByReplaced(sessionId, error) ? waitForNewTerminal() : rejection(error)
            } finally {
                entry.sending = false
                this.dropIfIdle(sessionId, entry)
            }
        }, pty)
    }

    /**
     * Drops what a sender queued, in every session: a phone device disconnected (`device:<id>`), or —
     * with a test — the phone connection turned off. Returns how many were dropped.
     */
    dropQueuedFrom(origin: string | ((origin: string | undefined) => boolean)): number {
        const matches = typeof origin === 'string' ? (from: string | undefined) => from === origin : origin
        let dropped = 0
        for (const [sessionId, rows] of [...this.unsent]) {
            const kept = rows.filter((row) => !matches(row.origin))
            if (kept.length === rows.length) continue
            dropped += rows.length - kept.length
            this.setUnsent(sessionId, kept)
        }
        for (const [sessionId, entry] of [...this.watched]) {
            const kept = entry.queue.filter((message) => !matches(message.origin))
            if (kept.length === entry.queue.length) continue
            dropped += entry.queue.length - kept.length
            entry.queue = kept
            this.bump(sessionId, entry)
            this.dropIfIdle(sessionId, entry)
        }
        return dropped
    }

    /** Enter in the terminal would answer a question that is open there: the person is told of it first. */
    private notSubmitted(sessionId: string): ChatSendResult {
        return this.asksNow(sessionId) ? ASKED_BEFORE_SUBMIT : NOT_SUBMITTED
    }

    private notSubmittedWords(sessionId: string): string {
        return this.asksNow(sessionId) ? ASKED_BEFORE_SUBMIT.message : UNSENT_MESSAGES.not_submitted
    }

    private asksNow(sessionId: string): boolean {
        const { mirror } = this.deps
        return mirror.asksQuestion ? mirror.asksQuestion(sessionId) : mirror.showsAwaitingInput(sessionId)
    }

    /** A queued message that did not go: kept as a «Not sent» row with why (019248e1), never typed again on its own. */
    private markUnsent(sessionId: string, message: QueueItem, reason: UnsentMessage['reason'], detail?: string): void {
        const summary = reason === 'not_submitted' ? this.notSubmittedWords(sessionId) : UNSENT_MESSAGES[reason]
        const row: UnsentItem = {
            id: message.id,
            text: message.text,
            reason,
            message: !detail ? summary : reason === 'not_known' || reason === 'not_submitted' ? detail : `${summary} ${detail}`,
            ...(message.origin !== undefined ? { origin: message.origin } : {}),
            ...(message.allowed ? { allowed: message.allowed } : {}),
            ...(reason === 'not_submitted' ? this.boxMark(sessionId, message.text) : {})
        }
        console.warn(`[conversation] a queued message did not go (${reason}); kept as not sent`, sessionId)
        this.setUnsent(sessionId, [...(this.unsent.get(sessionId) ?? []), row])
    }

    /** How a not-submitted text shows in the input box now: its first words, and the paste placeholders there. None by an old screen, or by a question in the box's place: `settleUnsent` takes it once the box is read again. */
    private boxMark(sessionId: string, text: string): Pick<UnsentItem, 'box'> {
        if (this.deps.mirror.isBehind?.(sessionId) || this.asksNow(sessionId)) return {}
        const typed = this.deps.mirror.inputBox(sessionId)?.typed ?? ''
        return { box: { head: text.replace(/\s+/g, ' ').trim().slice(0, BOX_HEAD_CHARS), placeholders: typed.match(PASTE_PLACEHOLDERS)?.length ?? 0 } }
    }

    /** Whether a not-submitted row's text has left the input box (a box on screen, without its words or with fewer placeholders). */
    private leftBox(sessionId: string, row: UnsentItem): boolean {
        if (!row.box) return false
        const box = this.deps.mirror.inputBox(sessionId)
        // a question stands in the box's place, and its edge reads as a box cut off by the screen: neither shows what the box holds
        if (!box || box.clipped || this.asksNow(sessionId)) return false
        if (holdsWords(box, row.box.head) || showsTailOf(box, row.text)) return false
        return row.box.placeholders === 0 || (box.typed.match(PASTE_PLACEHOLDERS)?.length ?? 0) < row.box.placeholders
    }

    /**
     * S4 (fb-1123 review): a «Not sent» row whose words left the terminal's input line — the person pressed Enter
     * there, or cleared it — turns `left_input` after two reads in a row: Retry would send it twice.
     */
    private settleUnsent(sessionId: string): void {
        const rows = this.unsent.get(sessionId)
        if (!rows?.some((row) => row.reason === 'not_submitted')) return
        let changed = false
        const words = this.notSubmittedWords(sessionId)
        const next = rows.map((held) => {
            if (held.reason !== 'not_submitted') return held
            // what to do about it follows the screen: answer the question first, or press Enter
            const saysWhatToDo = held.message === ASKED_BEFORE_SUBMIT.message || held.message === UNSENT_MESSAGES.not_submitted
            const row = saysWhatToDo && held.message !== words ? { ...held, message: words } : held
            changed ||= row !== held
            if (!row.box) {
                const marked = this.boxMark(sessionId, row.text)
                changed ||= marked.box !== undefined
                return { ...row, ...marked }
            }
            if (!this.leftBox(sessionId, row)) return row.goneReads ? { ...row, goneReads: 0 } : row
            const goneReads = (row.goneReads ?? 0) + 1
            changed = true
            return goneReads >= 2 ? { ...row, reason: 'left_input' as const, message: UNSENT_MESSAGES.left_input, goneReads } : { ...row, goneReads }
        })
        if (changed) this.setUnsent(sessionId, next)
    }

    private setUnsent(sessionId: string, all: UnsentItem[]): void {
        const rows = all.slice(-UNSENT_MAX)
        if (rows.length > 0) this.unsent.set(sessionId, rows)
        else this.unsent.delete(sessionId)
        // nobody watches without an entry: the next view reads the rows with its snapshot
        const entry = this.watched.get(sessionId)
        if (entry) this.noteState(sessionId, entry)
    }

    /**
     * Retry on a «Not sent» row: the guarded send, as if typed again in the box — refused (the words still in
     * the terminal's input line, a question, no agent) it stays, with the new reason. Taken off the list
     * while it goes, so a second tap does not send it twice.
     */
    private async retryUnsent(sessionId: string, row: UnsentItem, from?: From): Promise<ChatSendResult> {
        if (row.reason === 'left_input' || row.reason === 'not_known') return { status: 'rejected', reason: 'empty', message: row.message }
        // its words may have gone from the box since (sent from the terminal): read twice, then refuse rather than send twice
        if (row.reason === 'not_submitted' && this.deps.hasTerminal(sessionId)) {
            if ((await this.deps.mirror.flush(sessionId)) === false) return SCREEN_BEHIND
            // a row made by an old screen has no mark yet: what the input line holds now is the first there is to go by
            const marked = row.box ? row : { ...row, ...this.boxMark(sessionId, row.text) }
            if (this.leftBox(sessionId, marked)) {
                await sleep(RETRY_RECHECK_MS)
                if ((await this.deps.mirror.flush(sessionId)) === false) return SCREEN_BEHIND
                if (this.leftBox(sessionId, marked)) {
                    const left: UnsentItem = { ...row, reason: 'left_input', message: UNSENT_MESSAGES.left_input }
                    this.setUnsent(sessionId, (this.unsent.get(sessionId) ?? []).map((item) => (item.id === row.id ? left : item)))
                    return { status: 'rejected', reason: 'empty', message: left.message }
                }
            }
        }
        if (!(this.unsent.get(sessionId) ?? []).includes(row)) return { status: 'rejected', reason: 'empty', message: 'That message is no longer waiting.' }
        this.setUnsent(sessionId, (this.unsent.get(sessionId) ?? []).filter((item) => item !== row))
        if (row.allowed && !row.allowed()) return REVOKED
        const result = await this.send(sessionId, row.text, from)
        if (result.status !== 'rejected') return result
        // the row's own sender lost access: dropped, as its queue is. A tapping device that lost access
        // (`revoked` here is the tapper's) leaves the row to its owner
        if (row.allowed && !row.allowed()) return result
        const reason = isUnsentReason(result.reason) ? result.reason : row.reason
        const kept: UnsentItem = {
            ...row,
            reason,
            message: result.message,
            goneReads: 0,
            // typed again and left in the box: what the box shows of it now
            ...(result.reason === 'not_submitted' ? { box: undefined, ...this.boxMark(sessionId, row.text) } : {})
        }
        const rows = this.unsent.get(sessionId) ?? []
        if (!this.deps.session(sessionId)) return result
        this.setUnsent(sessionId, [kept, ...rows].sort((a, b) => unsentOrder(a.id) - unsentOrder(b.id)))
        return result
    }

    private async noteQueuedSend(sessionId: string, entry: Watched, message: QueueItem): Promise<void> {
        const command = /^\s*\//.test(message.text) ? terminalCommand(message.text, await this.listCommands(sessionId)) : null
        if (command) entry.terminalOpened = { id: message.id, command }
        else if (this.deps.session(sessionId)?.remoteHost && !/^\s*[/!]/.test(message.text)) {
            const conversation = this.deps.session(sessionId)?.cliSessionId
            const earlier = entry.sentConversation === conversation ? entry.sentFromQueue ?? [] : []
            entry.sentConversation = conversation
            entry.sentFromQueue = [...earlier, { id: message.id, text: message.text, at: Date.now() }].slice(-CHAT_TURN_LIMIT)
        }
    }

    /** The program in front: its id, null when only the shell is there, true when it cannot be told (no dep). */
    private async agentInFront(sessionId: string): Promise<string | null | true> {
        if (!this.deps.agentProcess) return true
        try {
            return await this.deps.agentProcess(sessionId)
        } catch (error) {
            console.error('[conversation] could not read the program in front', sessionId, error)
            return null
        }
    }

    private movedTo(sessionId: string, message: QueueItem): boolean {
        return message.pty !== this.deps.attachedPty?.(sessionId)
    }

    /** Whether `message` would still reach the program it was queued for. */
    private stillFor(message: QueueItem, front: string | null | true): boolean {
        return front === true || (front !== null && (message.process === null || message.process === front))
    }

    /**
     * Whether the session still shows the conversation `message` was written in. Known only once the
     * stored id changed: ClaudeSessionSync follows Claude’s `/resume`, CodexSessionLocator Codex’s `/new`,
     * `/resume` and `/fork` — except on the shared app-server, which needs an explicit connection.
     */
    private sameConversation(sessionId: string, message: QueueItem): boolean {
        if (message.conversation === null) return true
        const now = this.deps.session(sessionId)?.cliSessionId ?? null
        return now === null || now === message.conversation
    }

    private async typeQueued(sessionId: string, entry: Watched, message: QueueItem, received: Received, allowed: () => boolean): Promise<ChatSendResult> {
        let changed = false
        const canType = (): boolean => {
            if (!allowed()) return false
            changed = !this.sameConversation(sessionId, message)
            return !changed
        }
        try {
            if (await this.typeChat(sessionId, message.text, received, canType)) return { status: 'sent' }
            if (this.isCurrent(sessionId, entry)) this.markUnsent(sessionId, message, 'not_submitted')
            return this.notSubmitted(sessionId)
        } catch (error) {
            if (!changed || !allowed() || (error as { code?: string }).code !== 'revoked') throw error
            const detail = wasTyped(error) ? CHANGED_AFTER_TYPING : undefined
            this.markUnsent(sessionId, message, detail ? 'not_submitted' : 'conversation_changed', detail)
            return detail ? { ...CONVERSATION_CHANGED, message: detail } : CONVERSATION_CHANGED
        }
    }

    private received(sessionId: string): Received {
        return { at: performance.now(), conversation: this.deps.session(sessionId)?.cliSessionId }
    }

    private pauseIfUsed(sessionId: string, entry: Watched, error: unknown): void {
        if (!(error as { details?: { terminalUsed?: boolean } }).details?.terminalUsed) return
        for (const message of entry.queue) message.paused = true
        this.bump(sessionId, entry)
    }

    cancelQueued(sessionId: string): void {
        const entry = this.watched.get(sessionId)
        if (!entry || entry.queue.length === 0) return
        entry.queue.length = 0
        this.bump(sessionId, entry)
        this.dropIfIdle(sessionId, entry)
    }

    /**
     * Drops one queued message (its ✕, or Edit). True when it was still queued and is withdrawn now —
     * false when it already went (or never was), so Edit does not bring back text the agent has.
     */
    discardQueued(sessionId: string, id: string): boolean {
        const rows = this.unsent.get(sessionId) ?? []
        if (rows.some((row) => row.id === id)) {
            this.setUnsent(sessionId, rows.filter((row) => row.id !== id))
            return true
        }
        const entry = this.watched.get(sessionId)
        const index = entry?.queue.findIndex((message) => message.id === id) ?? -1
        if (!entry || index < 0) return false
        entry.queue.splice(index, 1)
        this.bump(sessionId, entry)
        this.dropIfIdle(sessionId, entry)
        return true
    }

    /**
     * "↑ Send now": types one queued message while the agent still works. The agent decides when
     * it reads it (Claude Code holds it for its next step). Refused like any send while a question
     * is on screen or the terminal's input line holds text — then it stays queued.
     */
    async sendQueuedNow(sessionId: string, id: string, from?: From): Promise<ChatSendResult> {
        const failed = this.unsent.get(sessionId)?.find((row) => row.id === id)
        if (failed) return this.retryUnsent(sessionId, failed, from)
        if (!this.watched.get(sessionId)?.queue.some((item) => item.id === id)) {
            return { status: 'rejected', reason: 'empty', message: 'That message is no longer waiting.' }
        }
        const received = this.received(sessionId)
        return this.inLane(sessionId, () => this.sendQueuedNowInLane(sessionId, id, senderOf(from), received))
    }

    private async sendQueuedNowInLane(sessionId: string, id: string, sender: ChatSender | null, received: Received): Promise<ChatSendResult> {
        // looked up again: what waited in the lane may have been sent, dropped or forgotten meanwhile
        const entry = this.watched.get(sessionId)
        const message = entry?.queue.find((item) => item.id === id)
        if (!entry || !message) return { status: 'rejected', reason: 'empty', message: 'That message is no longer waiting.' }
        if (!this.deps.hasTerminal(sessionId)) return { status: 'rejected', reason: 'not_running', message: 'The terminal for this session is not running.' }
        if (this.deps.mirror.hasExited(sessionId)) return { status: 'rejected', reason: 'exited', message: 'The shell in this session has exited.' }
        await this.refreshScreen(sessionId, entry, true)
        const blocked = this.blockedReason(sessionId, entry)
        if (blocked) return blocked
        if (!this.sameConversation(sessionId, message)) {
            const at = entry.queue.indexOf(message)
            if (at >= 0) entry.queue.splice(at, 1)
            this.markUnsent(sessionId, message, 'conversation_changed')
            this.bump(sessionId, entry)
            this.dropIfIdle(sessionId, entry)
            return CONVERSATION_CHANGED
        }
        const front = await this.agentInFront(sessionId)
        const unread = this.movedTo(sessionId, message) ? await this.noInputLine(sessionId, entry, front) : null
        if (unread) return unread
        if (!this.stillFor(message, front)) {
            const at = entry.queue.indexOf(message)
            if (at >= 0) entry.queue.splice(at, 1)
            this.markUnsent(sessionId, message, 'no_agent')
            this.bump(sessionId, entry)
            this.dropIfIdle(sessionId, entry)
            return NO_AGENT
        }
        const index = entry.queue.indexOf(message)
        if (index < 0) return { status: 'rejected', reason: 'empty', message: 'That message is no longer waiting.' }
        // the tap and the message's own sender both still allowed (a phone may tap a Mac's message)
        const allowed = (): boolean => (sender?.allowed() ?? true) && (message.allowed?.() ?? true)
        if (!allowed()) return REVOKED
        const ahead = entry.queue.slice(0, index)
        entry.queue.splice(index, 1)
        entry.sending = true
        try {
            // not put back in the queue when unsubmitted: the text is in the terminal's box, a later send would
            // type it twice — a «Not sent» row keeps it, retried only by the person
            const result = await this.typeQueued(sessionId, entry, message, received, allowed)
            if (result.status !== 'sent') return result
            for (const waiting of entry.queue) waiting.paused = false
            await this.noteQueuedSend(sessionId, entry, message)
            return { status: 'sent' }
        } catch (error) {
            // a remote session dropped mid-send (decision 0018): its text may already be in the host's box —
            // put back in the queue, a later send would type it twice. A «Not sent» row keeps it (review)
            const code = (error as { code?: string }).code
            if (!(message.allowed?.() ?? true)) console.warn('[conversation] dropped a queued message: its sender lost access', sessionId)
            else if (wasTyped(error) && unsentAfterTyping(code)) this.markUnsent(sessionId, message, unsentAfterTyping(code)!, code === OUTCOME_UNKNOWN_CODE ? (error as Error).message : undefined)
            else if (wasTyped(error) || code === 'remote_disconnected' || code === OUTCOME_UNKNOWN_CODE) {
                this.markUnsent(sessionId, message, 'failed', error instanceof Error ? error.message : String(error))
            } else {
                entry.queue.splice(entry.queue.findLastIndex((waiting) => ahead.includes(waiting)) + 1, 0, message)
                this.pauseIfUsed(sessionId, entry, error)
            }
            return rejection(error)
        } finally {
            entry.sending = false
            this.bump(sessionId, entry)
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * Stop: Esc to the agent's terminal — only while its screen shows a turn in progress
     * ("esc to interrupt"). At rest Esc would land in whatever the agent shows (a menu, the input
     * box), so it is refused then.
     */
    async interrupt(sessionId: string, from?: From): Promise<InterruptResult> {
        return this.inLane(sessionId, () => this.interruptInLane(sessionId, senderOf(from)))
    }

    private async interruptInLane(sessionId: string, sender: ChatSender | null): Promise<InterruptResult> {
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) {
            return { status: 'rejected', reason: 'not_running', message: 'The terminal for this session is not running.' }
        }
        const entry = this.entry(sessionId)
        await this.refreshScreen(sessionId, entry, true)
        if (entry.behind) {
            this.dropIfIdle(sessionId, entry)
            return { status: 'rejected', reason: 'not_stopped', message: "This app's copy of the screen has not caught up with the terminal, so nothing was pressed. Open the Terminal and press Esc there." }
        }
        if (!entry.working) {
            this.dropIfIdle(sessionId, entry)
            return { status: 'rejected', reason: 'not_working', message: 'The agent is not working on a turn.' }
        }
        if (sender && !sender.allowed()) {
            this.dropIfIdle(sessionId, entry)
            return REVOKED
        }
        const opencode = agentOf(this.deps.session(sessionId)) === 'opencode'
        // OpenCode already took one Esc (its row says `esc again to interrupt`): this one interrupts — no second
        const armed = opencode && opencodeAwaitsSecondEsc(this.deps.mirror.screen(sessionId))
        const refusal = this.refusal(sessionId)
        if (refusal) {
            this.dropIfIdle(sessionId, entry)
            return { status: 'rejected', reason: 'not_running', message: refusal }
        }
        if (!this.write(sessionId, INTERRUPT_KEY)) {
            this.dropIfIdle(sessionId, entry)
            return { status: 'rejected', reason: 'not_running', message: NOT_TAKING_INPUT }
        }
        if (opencode && !armed && !(await this.secondEsc(sessionId, sender))) {
            await this.refreshScreen(sessionId, entry, true)
            if (entry.working || entry.behind) {
                this.bump(sessionId, entry)
                this.dropIfIdle(sessionId, entry)
                const lost = this.refusal(sessionId)
                if (lost) return { status: 'rejected', reason: 'not_running', message: lost }
                if (entry.behind) return { status: 'rejected', reason: 'not_stopped', message: "Esc was pressed once, then this app's copy of the screen stopped following the terminal, so whether OpenCode stopped is not known. Open the Terminal and look; press Esc there if it still works." }
                return { status: 'rejected', reason: 'not_stopped', message: 'The screen still shows OpenCode working. Press Stop again.' }
            }
        }
        this.bump(sessionId, entry)
        this.dropIfIdle(sessionId, entry)
        return { status: 'stopped' }
    }

    /**
     * OpenCode's second Esc — only once its busy row turned into `esc again to interrupt` after the first. Not seen
     * within OPENCODE_SECOND_ESC_MS (the first was lost, the turn ended): nothing more is sent; an Esc that lands
     * on an idle OpenCode would go to its composer or a dialog (Codex review). Stop can be pressed again.
     */
    private async secondEsc(sessionId: string, sender: ChatSender | null): Promise<boolean> {
        const deadline = Date.now() + OPENCODE_SECOND_ESC_MS
        while (Date.now() < deadline) {
            await sleep(OPENCODE_SECOND_ESC_POLL_MS)
            if ((await this.deps.mirror.flush(sessionId)) === false) return false
            if (!opencodeAwaitsSecondEsc(this.deps.mirror.screen(sessionId))) continue
            if ((sender && !sender.allowed()) || this.refusal(sessionId)) return false
            return this.write(sessionId, INTERRUPT_KEY)
        }
        return false
    }

    /** Whether the terminal took the keys. One that waits for a new shell takes none, and Enter there would start it. */
    private write(sessionId: string, data: string): boolean {
        return !this.deps.awaitsNewShell?.(sessionId) && this.deps.writeInput(sessionId, data) !== false
    }

    private refusal(sessionId: string): string | null {
        return this.replaced(sessionId) ? TERMINAL_REPLACED : (this.deps.inputRefusal?.(sessionId) ?? null)
    }

    private replaced(sessionId: string): boolean {
        return this.lanePtys.has(sessionId) && this.lanePtys.get(sessionId) !== this.deps.attachedPty?.(sessionId)
    }

    /** Refused because the terminal was replaced, with nothing of it typed: the message still waits for its conversation. */
    private keptByReplaced(sessionId: string, error: unknown): boolean {
        return this.replaced(sessionId) && !wasTyped(error) && ['disconnected', AGENT_STARTING_CODE].includes((error as { code?: string }).code ?? '')
    }

    /** A picture the conversation holds (an image part's or a tool's `ref`), as a data: URL. */
    async getImage(sessionId: string, ref: string): Promise<string | null> {
        if (ref.startsWith(ATTACHMENT_IMAGE_REF)) return this.attachmentImage(sessionId, ref.slice(ATTACHMENT_IMAGE_REF.length))
        return this.withReader(sessionId, () => this.deps.reader.image(sessionId, ref))
    }

    /**
     * A picture the person attached (1c521ddd): their bubble draws it instead of only saying «Attached image».
     * Read only when this conversation names that file (as the phone's files: mentionedPaths) — a ref is
     * no key to another session's pictures — and only from the attachments folder (readChatAttachmentImage).
     * A remote session's path is the host's: none.
     */
    private async attachmentImage(sessionId: string, path: string): Promise<string | null> {
        // a reading from a moment ago may predate the message that attached it: then read once more, now
        const named = (await this.recentMentionedPaths(sessionId)).paths.has(path) || (await this.mentionedPaths(sessionId)).paths.has(path)
        if (!named) return null
        return readChatAttachmentImage(this.deps.attachmentRoot ?? chatAttachmentRoot(), path)
    }

    /** The whole output of a tool call the chat cut. */
    async getToolOutput(sessionId: string, ref: string): Promise<string | null> {
        const output = await this.withReader(sessionId, () => this.deps.reader.toolOutput(sessionId, ref))
        // shown whole, its paths are links too — the turns only hold the cut part
        if (output) {
            const named = new Set<string>()
            addLinkedText(named, output, AS_WRITTEN, undefined)
            const outputs = this.wholeOutputPaths.get(sessionId) ?? new Map<string, ExpandedOutput>()
            outputs.set(ref, { named, agyDigest: AGY_OUTPUT_REF.test(ref) ? outputDigest(output) : undefined })
            this.wholeOutputPaths.set(sessionId, outputs)
        }
        return output
    }

    /**
     * The files this session's chat shows as links, and its folder: what a phone may ask for (phoneFiles.ts).
     * Read anew for each request: a chat nobody has open has a record too, and the answer follows the conversation.
     */
    /**
     * mentionedPaths, shared by the asks of a moment: a bubble's thumbnails mount together (and again as the chat
     * scrolls), and each would read the record and walk every turn again. A few seconds old is new enough to say
     * a file was named — the record only grows.
     */
    recentMentionedPaths(sessionId: string): Promise<{ paths: ReadonlySet<string>; cwd?: string }> {
        // what decides the answer may change under a held reading (a session moved to a host): not held then
        if (this.deps.session(sessionId)?.remoteHost) return this.mentionedPaths(sessionId)
        const now = Date.now()
        const held = this.recentPaths.get(sessionId)
        if (held && now - held.at < RECENT_PATHS_MS) return held.paths
        const paths = this.mentionedPaths(sessionId)
        this.recentPaths.set(sessionId, { at: now, paths })
        // a failed read is not kept
        paths.catch(() => this.recentPaths.delete(sessionId))
        return paths
    }

    private addWholeOutputPaths(paths: Set<string>, sessionId: string, turns: ConversationTurn[], cwd: string | undefined, home: string | undefined): void {
        const outputs = this.wholeOutputPaths.get(sessionId)
        if (!outputs) return
        for (const turn of turns) {
            for (const part of turn.parts) {
                if (part.kind !== 'tool') continue
                const ref = part.output_ref ?? part.call_id
                const expanded = ref && outputs.get(ref)
                if (!expanded) continue
                if (expanded.agyDigest) {
                    const current = agyWholeOutput(part)
                    if (!current || outputDigest(displayedToolOutput(current)) !== expanded.agyDigest) continue
                }
                for (const target of expanded.named) addTarget(paths, target, cwd, home)
            }
        }
    }

    /**
     * A remote session's linked paths (decision 0026): written against the host folder with `~` kept, as RemoteFiles
     * asks for them — never compared with this Mac's files.
     */
    async remoteMentionedPaths(sessionId: string, remoteCwd: string | undefined): Promise<ReadonlySet<string>> {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.remoteHost || !info.cliSessionId || !agent) return new Set()
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            if (!read) return new Set()
            const paths = mentionedPaths(read.turns, remoteCwd, REMOTE_CHAT_HOME)
            // OpenCode rewrites a result under the same ref: what was read whole may no longer be in the chat
            if (agent !== 'opencode') this.addWholeOutputPaths(paths, sessionId, read.turns, remoteCwd, REMOTE_CHAT_HOME)
            return new Set([...paths].map(tidyHostPath))
        } catch {
            console.error('[conversation] remote mentions failed', sessionId)
            return new Set()
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    async mentionedPaths(sessionId: string): Promise<{ paths: ReadonlySet<string>; cwd?: string }> {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        const none = { paths: new Set<string>(), ...(info?.cwd ? { cwd: info.cwd } : {}) }
        // a remote session's paths are the host's: the same path here is another file (0010 stays this Mac's)
        if (!info?.cliSessionId || !agent || info.remoteHost) return none
        const entry = this.entry(sessionId)
        try {
            const read = this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            if (!read) return none
            const paths = mentionedPaths(read.turns, info.cwd, this.deps.home)
            this.addWholeOutputPaths(paths, sessionId, read.turns, info.cwd, this.deps.home)
            return { ...none, paths }
        } catch (error) {
            console.error('[conversation] mentions failed', sessionId, error)
            return none
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * The background commands and subagents of a Claude session, for the chip's list (ovis BackgroundTasks).
     * Read from its transcript as it grows; the screen's count settles what still runs (settleBackground).
     */
    async listBackgroundTasks(sessionId: string): Promise<BackgroundTaskList> {
        const now = Date.now()
        const empty: BackgroundTaskList = { tasks: [], moreRunning: 0, serverTime: new Date(now).toISOString() }
        const info = this.deps.session(sessionId)
        if (!info?.cliSessionId || agentOf(info) !== 'claude') return empty
        const entry = this.entry(sessionId)
        await this.refreshScreen(sessionId, entry)
        const shown = entry.reshown ?? entry
        const files = this.deps.reader.locate('claude', info.cliSessionId, info.cwd, sessionId)
        this.dropIfIdle(sessionId, entry)
        // the session's own file holds its subagents' folder; an older file of the thread does not
        const parentPath = files.find((file) => file.endsWith(`${info.cliSessionId}.jsonl`)) ?? files[files.length - 1]
        if (!parentPath) return { ...empty, moreRunning: (shown.background?.shells ?? 0) + (shown.background?.agents ?? 0) }
        const settled = settleBackground(this.backgroundReader.read(parentPath, now, info.cliSessionId), shown.background ?? null, !shown.working)
        return { ...empty, ...settled }
    }

    /**
     * The `/` commands the session's agent offers in its folder, from what is known now (no ssh): for a remote
     * session, the host list read last. The menu asks `commandsFor`, which reads the host when it must.
     */
    async listCommands(sessionId: string): Promise<ChatCommand[]> {
        const info = this.deps.session(sessionId)
        const agent = commandAgentOf(info)
        if (!agent || !this.deps.listCommands) return []
        // an agy chat on another machine is not read (RemoteTranscripts reads Claude only): no host list to show
        if (info?.remoteHost && agent === 'agy') return []
        if (info?.remoteHost && agent === 'opencode') return withBuiltins(this.deps.remoteCommands?.cached(sessionId) ?? [], openCodeBuiltins())
        // this Mac's skills and command files are not the host's: the host's own, and the agent's built-ins
        if (info?.remoteHost) return withBuiltins(this.deps.remoteCommands?.cached(sessionId) ?? [], await this.deps.listCommands(agent, undefined))
        return this.deps.listCommands(agent, info?.cwd, info?.claudeConfigDir)
    }

    /**
     * What the `/` menu shows (Mac and phone): `listCommands`, and for a remote session its host's skills and
     * command files read there (once per host, kept 10 minutes). When the host does not answer, the built-ins
     * and a notice row (`source: 'notice'`) the menu shows as one line.
     */
    async commandsFor(sessionId: string): Promise<ChatCommand[]> {
        const info = this.deps.session(sessionId)
        const key = this.commandsKey(sessionId, info)
        const agent = commandAgentOf(info)
        if (!info?.remoteHost || !agent || agent === 'agy' || !this.deps.listCommands || !this.deps.remoteCommands) return this.listCommands(sessionId)
        const own = agent === 'opencode' ? openCodeBuiltins() : this.deps.listCommands(agent, undefined)
        const reading = this.deps.remoteCommands.read(sessionId).catch(() => ({ commands: [], unavailable: 'Host skills unavailable.' }))
        // A cold host takes seconds (macmini 5.7 s: the login shell alone 4 s): the menu does not stay blank for
        // that. Past the wait it shows the built-ins (and any list kept from before) with a line saying the host's
        // are being read; the read goes on, and the menu asks again while that line shows (Composer).
        let timer: ReturnType<typeof setTimeout> | undefined
        const waited = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), this.deps.remoteCommands?.waitMs ?? REMOTE_COMMANDS_MENU_WAIT_MS)
        })
        const host = await Promise.race([reading, waited])
        clearTimeout(timer)
        // the session went on to another conversation meanwhile: this answer is about the one before
        if (this.commandsKey(sessionId, this.deps.session(sessionId)) !== key) return this.commandsFor(sessionId)
        const all = await own
        if (!host) {
            const line = `Reading skills on ${remoteHostLabel(info.remoteHost)}…`
            return [{ name: '', description: line, source: 'notice' }, ...withBuiltins(this.deps.remoteCommands.cached(sessionId), all)]
        }
        const list = withBuiltins(host.commands, all)
        return host.unavailable ? [{ name: '', description: host.unavailable, source: 'notice' }, ...list] : list
    }

    private commandsKey(sessionId: string, info: ConversationSessionInfo | null): string | undefined {
        return info?.remoteHost && agentOf(info) === 'codex' ? this.deps.remoteCommands?.key?.(sessionId) : undefined
    }

    /** Runs `find` with the session's transcript read (a view that is not open may have none yet). */
    private async withReader(sessionId: string, find: () => Promise<string | null>): Promise<string | null> {
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (!info?.cliSessionId || !agent) return null
        const entry = this.entry(sessionId)
        try {
            this.readRecord(sessionId, agent, info.cliSessionId, info.cwd, newTurn => newTurn)
            return await find()
        } catch (error) {
            console.error('[conversation] record lookup failed', sessionId, error)
            return null
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /**
     * Answers the card with keys — only when the screen still shows the menu the
     * card was drawn from (same question, options, highlighted option). The
     * person may have answered in the terminal already, or the agent moved on.
     */
    async answerPrompt(sessionId: string, answer: PromptAnswer, from?: From): Promise<PromptAnswerResult> {
        return this.inLane(sessionId, () => this.answerPromptInLane(sessionId, answer, senderOf(from))
            .then((result) => {
                if (result.status === 'answered') this.deps.cardAnsweredAt?.set(sessionId, performance.now())
                return result
            })
            .finally(() => this.deps.typing?.get(sessionId) === 'card' && this.deps.typing.delete(sessionId)))
    }

    private async answerPromptInLane(sessionId: string, answer: PromptAnswer, sender: ChatSender | null): Promise<PromptAnswerResult> {
        if (sender && !sender.allowed()) return REVOKED
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) {
            return { status: 'rejected', reason: 'not_running', message: 'The terminal for this session is not running.' }
        }
        if ((await this.deps.mirror.flush(sessionId)) === false) return { status: 'rejected', reason: 'not_answerable', message: NOT_ANSWERED_BEHIND }
        const driven = drivenAgentOf(this.deps.session(sessionId))
        const current = readsOnly(agentOf(this.deps.session(sessionId))) ? null : this.promptOn(sessionId, this.deps.mirror.screen(sessionId), driven ?? 'claude')
        const alreadyAnswered = current !== null && this.stillAnswered(sessionId, current)
        const hasChanged = !current || current.signature !== answer.signature || alreadyAnswered
        if (hasChanged || this.deps.typing?.get(sessionId) === 'keys') {
            const entry = this.entry(sessionId)
            await this.refreshScreen(sessionId, entry, true)
            this.bump(sessionId, entry)
            this.dropIfIdle(sessionId, entry)
            if (!hasChanged) return { status: 'rejected', reason: 'not_answerable', message: KEYS_GOING_IN }
            return { status: 'rejected', reason: 'prompt_changed', message: 'The question on screen changed. Look at it again before answering.' }
        }
        if (!current.answerable) return { status: 'rejected', reason: 'not_answerable', message: 'Answer this question in the terminal.' }
        this.deps.typing?.set(sessionId, 'card')
        if (current.agent === 'opencode') return this.answerOpenCode(sessionId, current, answer, sender)
        let steps
        try {
            steps = answerSteps(current, answer)
        } catch (error) {
            if (error instanceof PromptAnswerError) return { status: 'rejected', reason: 'bad_answer', message: error.message }
            throw error
        }
        this.holdAnswer(sessionId, current)
        const entry = this.entry(sessionId)
        entry.sending = true
        const target = confirmTarget(current, answer)
        try {
            let confirmed = false
            let sent = false
            const unread = (): PromptAnswerResult => {
                this.letAnswerGo(sessionId)
                return { status: 'rejected', reason: 'not_answerable', message: sent ? ANSWER_CUT_SHORT : NOT_ANSWERED_BEHIND }
            }
            for (const [index, step] of steps.entries()) {
                if (index > 0) await sleep(KEY_GAP_MS)
                // before every key, the arrows too: another dialog may have come up behind a screen that stands still
                if ((await this.deps.mirror.flush(sessionId)) === false) return unread()
                // disconnected between two keys: stop before the next (an Enter would pick an option)
                if (sender && !sender.allowed()) return REVOKED
                const moves = 'key' in step && (step.key === KEYS.up || step.key === KEYS.down)
                // the moves are done: a key typed in the raw terminal (the Mac, a phone's Terminal tab —
                // outside this lane) may have moved the highlight between ours. Enter only on the option meant.
                if (!moves && !confirmed) {
                    const highlighted = await this.highlightsOption(sessionId, current, target)
                    if (highlighted === null) return unread()
                    if (!highlighted) {
                        this.letAnswerGo(sessionId)
                        const entry = this.entry(sessionId)
                        await this.refreshScreen(sessionId, entry, true)
                        this.bump(sessionId, entry)
                        console.warn('[conversation] card answer stopped before Enter: the highlight is not on the option meant', sessionId)
                        return { status: 'rejected', reason: 'prompt_changed', message: 'The highlighted option changed while answering. Look at the question again.' }
                    }
                    confirmed = true
                    if (sender && !sender.allowed()) return REVOKED
                }
                // checked before every key: a drop between two keys must not send the rest to this Mac
                const refusal = this.refusal(sessionId)
                if (refusal || !this.write(sessionId, 'key' in step ? step.key : step.text)) {
                    this.letAnswerGo(sessionId)
                    this.bump(sessionId, entry)
                    return { status: 'rejected', reason: 'not_running', message: refusal ?? NOT_TAKING_INPUT }
                }
                sent = true
            }
        } finally {
            entry.sending = false
            this.dropIfIdle(sessionId, entry)
        }
        return { status: 'answered' }
    }

    private openCodeFrame(id: string): OpenCodeFrame | null {
        const info = this.deps.session(id)
        const frame = agentOf(info) === 'opencode' ? this.deps.mirror.opencodePrompt?.(id, JSON.stringify([id, info?.remoteHost, info?.cliSessionId])) : null
        if (!frame) {
            this.openCodeDialogs.delete(id)
            return null
        }
        const { menu } = frame
        let active = this.openCodeDialogs.get(id)
        if (active?.dialog !== menu.dialog) {
            active = { dialog: menu.dialog, serial: ++this.openCodeSerial }
            this.openCodeDialogs.set(id, active)
        }
        const identity = (hash: string) => createHash('sha256').update(active.serial + '/' + hash).digest('hex')
        return { ...frame, menu: { ...menu, dialog: identity(menu.dialog), signature: identity(menu.signature) } }
    }

    private async answerOpenCode(id: string, menu: PromptMenu, answer: PromptAnswer, sender: ChatSender | null): Promise<PromptAnswerResult> {
        let keys
        try {
            keys = openCodeKeys(menu, answer)
        } catch (error) {
            if (error instanceof PromptAnswerError) return { status: 'rejected', reason: 'bad_answer', message: error.message }
            throw error
        }

        const entry = this.entry(id)
        entry.sending = true
        this.holdAnswer(id, menu)
        let finished = false
        try {
            for (const [index, key] of keys.entries()) {
                // Wait only for the redraw caused by our previous key, never for a missing dialog to return.
                const deadline = Date.now() + CONFIRM_MS
                for (;;) {
                    if (await this.deps.mirror.flush(id) === false) {
                        return { status: 'rejected', reason: 'not_answerable', message: index ? ANSWER_CUT_SHORT : NOT_ANSWERED_BEHIND }
                    }
                    if (sender && !sender.allowed()) return REVOKED
                    const shown = this.openCodeFrame(id)
                    if (shown?.menu.dialog === menu.dialog && key.ready(shown)) {
                        if (key.requiredColumns && key.requiredColumns > (shown.customColumns ?? 0)) {
                            return { status: 'rejected', reason: 'bad_answer', message: OPENCODE_TERMINAL_ANSWER }
                        }
                        break
                    }
                    if (!index || shown?.menu.dialog !== menu.dialog || Date.now() >= deadline) {
                        return { status: 'rejected', reason: 'prompt_changed', message: 'The question changed. Check the terminal before answering again.' }
                    }
                    await sleep(CONFIRM_POLL_MS)
                }
                const refusal = this.refusal(id)
                if (refusal || !this.write(id, key.data)) {
                    return { status: 'rejected', reason: 'not_running', message: refusal ?? NOT_TAKING_INPUT }
                }
            }
            finished = true
            return { status: 'answered' }
        } finally {
            if (!finished) this.letAnswerGo(id)
            entry.sending = false
            this.bump(id, entry)
            this.dropIfIdle(id, entry)
        }
    }

    /** The question on these rows. A plan the screen holds only a part of is read from its file, when that is this plan's. */
    private promptOn(sessionId: string, rows: string[], agent: ConversationAgent): PromptMenu | null {
        if (agentOf(this.deps.session(sessionId)) === 'opencode') return this.openCodeFrame(sessionId)?.menu ?? null
        const menu = readPrompt(rows, agent)
        const entry = this.watched.get(sessionId)
        if (!menu?.plan || menu.plan.whole) {
            if (entry) entry.cutPlan = undefined
            return menu && withPlanText(menu, null)
        }
        const { fileNameEnd } = menu.plan
        // another Mac's session has its plan file there
        const readable = this.deps.planFolder && fileNameEnd && !this.deps.session(sessionId)?.remoteHost
        const file = readable ? readPlanFile(this.deps.planFolder!(sessionId), fileNameEnd, this.deps.liveConversation?.(sessionId) ?? '') : null
        if (!file) return withPlanText(menu, null)
        const before = entry?.cutPlan
        // 0: nothing was printed since the app took the terminal over, so when the dialog was drawn is not known
        const drawnAt = this.deps.mirror.lastOutputAt(sessionId)
        const changed = (before !== undefined && before !== file.text && isPartOf(before, menu.plan)) || (drawnAt > 0 && file.writtenAt > drawnAt + PLAN_WRITTEN_BEFORE_MS)
        if (entry && !changed) entry.cutPlan = file.text
        return withPlanText(menu, changed ? null : file.text)
    }

    /**
     * Whether the screen shows `menu` (the same dialog) with option `target` highlighted
     * (-1: a multiple choice's Next/Submit row), waiting up to CONFIRM_MS for the agent to draw the
     * keys already sent. Ticks may differ: the keys sent so far tick rows. Null: the screen cannot be read now.
     */
    private async highlightsOption(sessionId: string, menu: PromptMenu, target: number): Promise<boolean | null> {
        const agent = drivenAgentOf(this.deps.session(sessionId)) ?? 'claude'
        const deadline = Date.now() + CONFIRM_MS
        for (;;) {
            if ((await this.deps.mirror.flush(sessionId)) === false) return null
            const now = this.promptOn(sessionId, this.deps.mirror.screen(sessionId), agent)
            const same =
                now !== null &&
                now.kind === menu.kind &&
                now.question === menu.question &&
                // an approval of another command or plan asks the same question with the same options
                ((now.kind !== 'permission' && now.kind !== 'plan') || now.dialog === menu.dialog) &&
                now.options.length === menu.options.length &&
                now.options.every((option, index) => option.label === menu.options[index].label)
            if (!same) return false
            const selected = now.options.findIndex((option) => option.selected)
            if (selected === target && (target >= 0 || now.submitRow?.selected === true)) return true
            if (Date.now() >= deadline) return false
            await sleep(CONFIRM_POLL_MS)
        }
    }

    /**
     * Claude or Codex is in front but its input line is not on screen: what is typed now reaches a program whose screen
     * is not read — still starting (its terminal may still read lines: Enter becomes a line break, the words stay —
     * found-defects «sent before the restored agent is up»), or a layout not recognised. Refused whatever its age;
     * the Chat keeps the words and the person looks in the terminal. Only the wording tells a fresh program.
     */
    private async noInputLine(sessionId: string, entry: Watched, front: string | null | true): Promise<ChatSendResult | null> {
        if (typeof front !== 'string' || entry.working || entry.prompt) return null
        const agent = agentOf(this.deps.session(sessionId))
        if (agent !== 'claude' && agent !== 'codex' && !entry.queue.some((message) => this.movedTo(sessionId, message))) return null
        if (this.agentInputShown(sessionId)) return null
        const age = this.deps.agentAgeSeconds ? await this.deps.agentAgeSeconds(sessionId, front) : null
        return age !== null && age < AGENT_STARTING_SECONDS ? AGENT_STARTING : NO_INPUT_LINE
    }

    private async shellJustStarted(sessionId: string, conversation: string | undefined): Promise<boolean> {
        if (!conversation || !this.deps.shellAgeSeconds) return false
        const age = await this.deps.shellAgeSeconds(sessionId)
        return age !== null && age < AGENT_STARTING_SECONDS
    }

    /** `returns`: it comes back on its own. A person's send meets the window check right before typing: the key that closed one may not be on the screen yet. */
    private blockedReason(sessionId: string, entry: Watched, returns = false): ChatSendResult | null {
        if (entry.behind) return SCREEN_BEHIND
        const mirror = this.deps.mirror
        const asks = mirror.asksQuestion ? mirror.asksQuestion(sessionId) : mirror.showsAwaitingInput(sessionId)
        if (entry.prompt || (asks && !entry.working)) {
            return {
                status: 'rejected',
                reason: 'awaiting_input',
                message: 'The agent is asking a question. Answer it first — Enter would pick the highlighted option.'
            }
        }
        const agent = agentOf(this.deps.session(sessionId))
        const claude = agent === 'claude'
        // Only Claude's box is read from its rules. Codex has no box: rules on its screen are its output
        // (a table's separators read as one — fb-1117 1d15e1c2), and its input is the `›` line.
        // After the question test above, on purpose: a Codex approval menu's `› 1. Yes, proceed` row reads
        // as typed text to codexInput, and Enter would pick it — it must be refused as awaiting_input.
        const box = agent === 'codex' ? mirror.codexInput(sessionId) : agent === 'opencode' ? (mirror.opencodeInput?.(sessionId) ?? null) : mirror.inputBox(sessionId)
        const clipped = box?.clipped === true && claude
        if (box?.typed.trim() || clipped) {
            const draft = claude ? clearableDraft(box) : null
            return {
                status: 'rejected',
                reason: 'input_busy',
                message: 'The terminal input line already has text. Send or clear it in the terminal first, so the two do not mix.',
                ...(draft !== null ? { draft } : {})
            }
        }
        return returns && agent === 'opencode' && mirror.opencodeWindow?.(sessionId) ? WINDOW_OPEN : null
    }

    /**
     * Empties Claude's input box for a send the person agreed to: only while it holds exactly
     * `expected`, with Ctrl+K then Ctrl+U (the row after the cursor, then before it — ovis
     * CLAUDE_CLEAR_INPUT_KEYS, measured on 2.1.295; Ctrl+Y puts it back). Returns what still
     * blocks the send, or null once the box reads empty.
     */
    private async clearDraft(sessionId: string, entry: Watched, expected: string, refused: ChatSendResult, allowed?: () => boolean): Promise<ChatSendResult | null> {
        const draft = clearableDraft(this.deps.mirror.inputBox(sessionId))
        if (draft === null || draft !== expected) return refused
        if (!(await this.emptyBox(sessionId, 1, allowed))) {
            if (allowed && !allowed()) return REVOKED
            return { status: 'rejected', reason: 'input_busy', message: 'The terminal input line did not empty. Clear it in the terminal.' }
        }
        await this.refreshScreen(sessionId, entry, true)
        return this.blockedReason(sessionId, entry)
    }

    /** Ctrl+K, Ctrl+U, then waits for the box to read empty. False when it did not in time. */
    /**
     * `rounds`: a box of several lines takes Ctrl+K·Ctrl+U per line, and a Backspace to join it to the one above —
     * repeated, each round only while text is left (Stop's returned prompt, f49af50a r2). One round otherwise.
     */
    private async emptyBox(sessionId: string, rounds = 1, allowed?: () => boolean): Promise<boolean> {
        const refused = (): boolean => this.refusal(sessionId) !== null || (allowed !== undefined && !allowed())
        for (let round = 0; round < rounds; round++) {
            if ((await this.deps.mirror.flush(sessionId)) === false || refused()) return false
            if (round > 0) {
                if (!this.deps.mirror.inputBox(sessionId)?.typed.trim()) return true
                // asked again after the await: a drop during the flush must not send these keys to this Mac (review)
                if (refused()) return false
                if (!this.write(sessionId, BACKSPACE)) return false
            }
            for (const key of CLEAR_INPUT_KEYS) if (!this.write(sessionId, key)) return false
            if (rounds > 1) await sleep(CLEAR_POLL_MS)
        }
        const deadline = Date.now() + CLEAR_WAIT_MS
        for (;;) {
            if ((await this.deps.mirror.flush(sessionId)) === false) return false
            if (!this.deps.mirror.inputBox(sessionId)?.typed.trim()) return true
            if (Date.now() >= deadline) return false
            await sleep(CLEAR_POLL_MS)
        }
    }

    /**
     * A session notice (decision 0025) typed once, only when the agent rests: its input drawn, nothing typed in it,
     * no question, not working, quiet for `quietMs`, and nothing of the Chat's own being typed or queued. Anything
     * else is a reason to come back later — the delivery keeps its own retries, never the Chat queue (a queued
     * message that does not go is never typed again). A line still in the box is `left`. If we lost sight of it
     * the outcome is `unknown`. Neither permits typing another copy.
     */
    async deliverNotice(sessionId: string, text: string, quietMs: number, options: { appLine?: boolean; allowedBeforeWrite?: () => boolean } = {}): Promise<NoticeAttempt> {
        const received = this.received(sessionId)
        const noticeSince = options.appLine ? undefined : received.at
        const wait = (reason: NoticeWaitReason): NoticeAttempt => ({ status: 'waiting', reason })
        const away = (): NoticeAttempt => wait(this.refusal(sessionId) === REMOTE_AGENT_STARTING ? 'starting' : 'remote_disconnected')
        if (!this.deps.session(sessionId)) return { status: 'gone' }
        if (!this.deps.hasTerminal(sessionId)) return wait('not_running')
        if (this.deps.mirror.hasExited(sessionId)) return wait('exited')
        if (this.refusal(sessionId)) return away()
        const entry = this.entry(sessionId)
        const pty = this.deps.attachedPty?.(sessionId)
        try {
            await this.refreshScreen(sessionId, entry, true)
            if (entry.behind) return wait('screen_behind')
            const blocked = this.blockedReason(sessionId, entry, true)
            if (blocked?.status === 'rejected') return wait(blocked.reason === 'input_busy' ? 'input_busy' : 'awaiting_input')
            if (entry.working || entry.queue.length > 0 || entry.sending || this.lanes.has(sessionId)) return wait('working')
            if (Date.now() - (this.deps.mirror.lastScreenChangeAt?.(sessionId) ?? this.deps.mirror.lastOutputAt(sessionId)) < quietMs) return wait('working')
            if (!this.agentInputShown(sessionId)) return wait('starting')
            const program = await this.agentInFront(sessionId)
            if (program === null) return wait('no_agent')
            if (this.refusal(sessionId)) return away()
            entry.sending = true
            return await this.inLane(sessionId, async () => {
                try {
                    const agent = agentOf(this.deps.session(sessionId)) ?? undefined
                    const draft: NoticeDraft | undefined = noticeSince !== undefined && typeof program === 'string' && /^\d+$/.test(program)
                        ? { program, quietMs, chatIdle: () => !this.hasQueuedWork(sessionId) && !this.lanes.has(sessionId) }
                        : undefined
                    const sent = await this.deps.type(sessionId, text, undefined, agent, { pty, noticeSince, noticeDraft: draft, received, ...options })
                    if (sent) return { status: 'sent' } as const
                    return { status: 'left', ...(draft?.retry ? { retry: draft.retry } : {}) } as const
                } catch (error) {
                    const code = (error as { code?: string }).code
                    if (code === OUTCOME_UNKNOWN_CODE) return { status: 'unknown' } as const
                    if (wasTyped(error)) return { status: 'left' } as const
                    if (code === 'superseded') return { status: 'gone' } as const
                    if (code === 'awaiting_input' || code === 'input_busy') return wait(code)
                    if (code === 'exited') return wait('exited')
                    if (code === SCREEN_BEHIND_CODE) return wait('screen_behind')
                    if (code === 'no_foreground') return wait('no_agent')
                    if (code === 'remote_disconnected') return wait('remote_disconnected')
                    if (code === AGENT_STARTING_CODE) return wait('starting')
                    if (code === 'not_started') return wait('not_running')
                    console.warn('[notices] typing failed', sessionId, error)
                    return wait('failed')
                } finally {
                    entry.sending = false
                }
            }, pty)
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    /** The agent has drawn the place its prompt goes: Claude's and agy's box, Codex's `›` line, OpenCode's input. */
    private agentInputShown(sessionId: string): boolean {
        const agent = agentOf(this.deps.session(sessionId))
        const mirror = this.deps.mirror
        if (agent === 'codex') return mirror.codexInput(sessionId) !== null
        if (agent === 'opencode') return (mirror.opencodeInput?.(sessionId) ?? null) !== null
        return mirror.inputBox(sessionId) !== null
    }

    /**
     * Chat → Terminal (4b9cb0c2): the chat's unsent text into Claude's input box, without Enter — never
     * over text already there, never onto a question. Several lines (or a long one) go as one bracketed
     * paste, so no line is sent on its own and a long line is not cut (edge-audit 7). Claude only.
     */
    async placeDraftInTerminal(sessionId: string, raw: string, from?: From): Promise<DraftToTerminalResult> {
        const sender = senderOf(from)
        const text = raw.replace(/\s+$/, '')
        if (!text.trim()) return { status: 'refused', reason: 'empty' }
        if (text.length > MAX_TEXT_LENGTH) return { status: 'refused', reason: 'too_large' }
        const info = this.deps.session(sessionId)
        if (agentOf(info) !== 'claude') return { status: 'unsupported' }
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) return { status: 'refused', reason: 'not_running' }
        const entry = this.entry(sessionId)
        const conversation = info?.cliSessionId ?? null
        try {
            return await this.inLane(sessionId, () => this.placeDraftInLane(sessionId, entry, text, sender, conversation))
        } finally {
            this.dropIfIdle(sessionId, entry)
        }
    }

    private async placeDraftInLane(sessionId: string, entry: Watched, text: string, sender: ChatSender | null, conversation: string | null): Promise<DraftToTerminalResult> {
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) return { status: 'refused', reason: 'not_running' }
        const info = this.deps.session(sessionId)
        if (agentOf(info) !== 'claude' || !sameStoredConversation(conversation, info?.cliSessionId ?? null)) return { status: 'refused', reason: 'no_agent' }
        // before the screen: `ps` takes a while, and a question may come up meanwhile
        if ((await this.agentInFront(sessionId)) === null) return { status: 'refused', reason: 'no_agent' }
        await this.refreshScreen(sessionId, entry, true)
        if (entry.behind) return { status: 'refused', reason: 'screen_behind' }
        const blocked = this.blockedReason(sessionId, entry)
        if (blocked?.status === 'rejected' && blocked.reason === 'awaiting_input') return { status: 'refused', reason: 'awaiting_input' }
        if (blocked?.status === 'rejected' && blocked.reason === 'input_busy') return { status: 'busy', ...(blocked.draft !== undefined ? { draft: blocked.draft } : {}) }
        if (sender && !sender.allowed()) return { status: 'refused', reason: 'revoked' }
        if (this.refusal(sessionId)) return { status: 'refused', reason: 'not_running' }
        const paste = text.includes('\n') || text.length > TYPED_LINE_MAX
        return this.write(sessionId, paste ? `\x1b[200~${text}\x1b[201~` : text) ? { status: 'placed' } : { status: 'refused', reason: 'not_running' }
    }

    /**
     * Terminal → Chat (4b9cb0c2): a one-row draft in Claude's box moves out (Ctrl+K, Ctrl+U) for the chat
     * to take. More rows, bash mode or a paste placeholder stay — those keys edit one row. Claude only.
     */
    async takeTerminalDraft(sessionId: string, from?: From, returned?: string): Promise<DraftFromTerminalResult> {
        const sender = senderOf(from)
        if (agentOf(this.deps.session(sessionId)) !== 'claude') return { status: 'unsupported' }
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) return { status: 'empty' }
        const conversation = this.deps.session(sessionId)?.cliSessionId ?? null
        return this.inLane(sessionId, () => this.takeTerminalDraftInLane(sessionId, sender, conversation, returned))
    }

    private async takeTerminalDraftInLane(sessionId: string, sender: ChatSender | null, conversation: string | null, returned?: string): Promise<DraftFromTerminalResult> {
        const info = this.deps.session(sessionId)
        if (agentOf(info) !== 'claude' || !this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) return { status: 'empty' }
        if (!sameStoredConversation(conversation, info?.cliSessionId ?? null) || (await this.agentInFront(sessionId)) === null) return { status: 'left', reason: 'kept' }
        if ((await this.deps.mirror.flush(sessionId)) === false) return { status: 'left', reason: 'screen_behind' }
        const mirror = this.deps.mirror
        if (mirror.asksQuestion ? mirror.asksQuestion(sessionId) : mirror.showsAwaitingInput(sessionId)) return { status: 'empty' }
        const box = mirror.inputBox(sessionId)
        if (!box || (!box.typed.trim() && !box.clipped)) return { status: 'empty' }
        const going = this.deps.typing?.get(sessionId)
        if (typeof going === 'object' && holdsOnlyGoingIn(box, going)) return { status: 'empty' }
        if (box.hiddenAbove) return { status: 'left', reason: 'several_lines' }
        const allowed = sender ? () => sender.allowed() : undefined
        // Stop's prompt back in the box (f49af50a r2): a long one wraps over rows, a pasted one shows as «[Pasted text
        // #1 +N lines]» — neither is a one-row draft, so it stayed in the terminal. The chat knows the words it sent:
        // when the box holds just them, the box empties and the whole message comes back.
        // a thread's first message came back with its brief (fb-1204 a71d6af7): the words alone go to the chat box
        const bot = this.deps.session(sessionId)?.bot
        const returnedWith = returned?.trim() ? [returned, withThreadBrief(returned), ...(bot ? [withBotPreamble(bot, returned)] : [])] : []
        // Claude Code draws decomposed letters (a Mac file name's) composed
        if (returnedWith.some((words) => holdsReturnedPrompt(box, words) || holdsReturnedPrompt(box, words.normalize('NFC')))) {
            if (sender && !sender.allowed()) return { status: 'left', reason: 'kept' }
            // counted before the first key: a round clears one row, and stopping short of the last one would lose words
            const rounds = Math.max(RETURNED_CLEAR_ROUNDS, box.boxRows ?? 0)
            if (!(await this.emptyBox(sessionId, rounds, allowed))) return { status: 'left', reason: sender && !sender.allowed() ? 'kept' : 'not_cleared' }
            return { status: 'moved', text: (returned ?? '').replace(/\s+$/, '') }
        }
        const draft = clearableDraft(box)
        if (draft === null) return { status: 'left', reason: box.clipped || (box.typedRows ?? 0) > 1 ? 'several_lines' : 'kept' }
        if (sender && !sender.allowed()) return { status: 'left', reason: 'kept' }
        if (!(await this.emptyBox(sessionId, 1, allowed))) return { status: 'left', reason: sender && !sender.allowed() ? 'kept' : 'not_cleared' }
        return { status: 'moved', text: draft }
    }

    private entry(sessionId: string): Watched {
        let entry = this.watched.get(sessionId)
        if (!entry) {
            entry = { subscribers: 0, revision: 1, lastKey: '', lastScreenAt: -1, working: false, screenMode: null, prompt: null, queue: [], sending: false, terminalOpened: null }
            this.watched.set(sessionId, entry)
        }
        return entry
    }

    /** Lets go of a session nobody watches — after IDLE_KEEP_MS, if nobody came back for it by then. */
    private holdAnswer(sessionId: string, menu: PromptMenu): void {
        this.letAnswerGo(sessionId)
        const held: AnsweredQuestion = { question: questionOf(menu), at: Date.now(), seenAt: this.outputMark(sessionId) }
        if (!this.deps.mirror.onParsed) {
            held.watch = setInterval(() => {
                if (this.lastAnswer.get(sessionId) !== held) return
                const mark = this.outputMark(sessionId)
                if (mark === held.seenAt) return
                held.seenAt = mark
                this.lookForAnsweredQuestion(sessionId)
            }, ANSWER_WATCH_MS)
            held.watch.unref?.()
        }
        this.lastAnswer.set(sessionId, held)
    }

    /**
     * Lets the answered question go once the screen shows the agent past it: another question, or no question
     * with the agent at work or at its input box. A screen with neither is a dialog half redrawn (its frame
     * split across chunks), not the question gone.
     */
    private lookForAnsweredQuestion(sessionId: string): void {
        const held = this.lastAnswer.get(sessionId)
        if (!held) return
        const rows = this.deps.mirror.screen(sessionId)
        const shown = this.promptOn(sessionId, rows, drivenAgentOf(this.deps.session(sessionId)) ?? 'claude')
        const gone = shown ? questionOf(shown) !== held.question : screenShowsBusy(rows) || screenShowsInputBox(rows) || screenShowsCodexPrompt(rows)
        if (gone) this.letAnswerGo(sessionId)
    }

    private stillAnswered(sessionId: string, current: PromptMenu): boolean {
        const held = this.lastAnswer.get(sessionId)
        if (!held) return false
        if (Date.now() - held.at >= (this.deps.answerHoldMs ?? ANSWER_HOLD_MS)) {
            this.letAnswerGo(sessionId)
            return false
        }
        return questionOf(current) === held.question
    }

    private letAnswerGo(sessionId: string): void {
        const held = this.lastAnswer.get(sessionId)
        if (held?.watch) clearInterval(held.watch)
        this.lastAnswer.delete(sessionId)
    }

    private outputMark(sessionId: string): number {
        const mirror = this.deps.mirror
        return mirror.outputCount ? mirror.outputCount(sessionId) : mirror.lastOutputAt(sessionId)
    }

    private dropIfIdle(sessionId: string, entry: Watched): void {
        if (!this.idle(entry)) return
        if (entry.idleTimer) clearTimeout(entry.idleTimer)
        entry.idleTimer = setTimeout(() => {
            entry.idleTimer = undefined
            if (this.watched.get(sessionId) !== entry || !this.idle(entry)) return
            this.watched.delete(sessionId)
            this.deps.reader.forget(sessionId)
            if (this.watched.size === 0) this.stopTimer()
        }, this.deps.idleKeepMs ?? IDLE_KEEP_MS)
        entry.idleTimer.unref?.()
    }

    private idle(entry: Watched): boolean {
        return entry.subscribers === 0 && entry.queue.length === 0 && !entry.sending
    }

    /** Every read of the record goes through here: it takes the new lines, so the next poll sees nothing new and an open Chat is told now. `tells`: only for some of them. */
    private readRecord(sessionId: string, agent: ChatAgent, id: string, cwd?: string, tells?: (newTurn: boolean) => boolean) {
        const read = this.deps.reader.read(sessionId, agent, id, cwd)
        const entry = this.watched.get(sessionId)
        if (read && entry && (read.changed || tells)) {
            const lastTurn = `${read.turns.length}:${JSON.stringify(read.turns.at(-1))}`
            if (read.changed && (tells?.(lastTurn !== entry.lastTurn) ?? true)) this.bump(sessionId, entry)
            entry.lastTurn = lastTurn
        }
        return read
    }

    private bump(sessionId: string, entry: Watched): void {
        entry.revision += 1
        if (entry.subscribers > 0 && this.isCurrent(sessionId, entry)) this.deps.onChange(sessionId, entry.revision)
    }

    /** False once the session was forgotten, also when one with its id is back: what still ends for `entry` is nobody's. */
    private isCurrent(sessionId: string, entry: Watched): boolean {
        return this.watched.get(sessionId) === entry
    }

    /**
     * Working and the menu, re-read only when the terminal printed since the last read (`force`:
     * always). The mirror parses what arrives asynchronously: it is flushed first, and only the
     * output time it was flushed up to counts as read — a screen read before it is drawn would be
     * kept until the next output (a question card staying after its answer, or never showing).
     */
    private async refreshScreen(sessionId: string, entry: Watched, force = false): Promise<boolean> {
        // read before the flush, so a chunk that comes after counts as new. A count, not the time: the
        // agent closing a menu in two writes within one millisecond left the card up until more output came
        // (chat-gap-r3-1109, T113 — the screen was read between the two)
        const mirror = this.deps.mirror
        const outputAt = mirror.outputCount ? mirror.outputCount(sessionId) : mirror.lastOutputAt(sessionId)
        const exited = mirror.hasExited(sessionId) ? (this.deps.awaitsNewShell?.(sessionId) ? 'host' : this.deps.session(sessionId)?.cliSessionId ? 'resumable' : 'shell') : undefined
        const live = this.deps.liveConversation?.(sessionId)
        const snapshotVersion = mirror.snapshotVersion?.(sessionId)
        if (!force && !entry.behind && outputAt === entry.lastScreenAt && exited === entry.exited && live === entry.liveConversation) {
            if (snapshotVersion === entry.snapshotVersion || (await mirror.flush(sessionId)) === false) return false
            entry.snapshotVersion = snapshotVersion
            entry.reshown = this.readShown(sessionId, exited)
            return this.noteState(sessionId, entry)
        }
        // an ended program prints nothing more: what is read of it is what there is
        entry.behind = (await mirror.flush(sessionId)) === false && !exited
        entry.exited = exited
        entry.lastScreenAt = outputAt
        entry.snapshotVersion = snapshotVersion
        entry.reshown = undefined
        entry.liveConversation = live
        // an old screen tells nothing of what the input line holds
        if (!entry.behind) this.settleUnsent(sessionId)
        const screen = this.deps.mirror.screen(sessionId)
        const shownKey = rowsThroughInputBox(rowsWithoutSnow(screen)).join('\n')
        if (shownKey !== entry.shownKey) {
            entry.shownKey = shownKey
            entry.shownChangedAt = mirror.lastOutputAt(sessionId)
        }
        Object.assign(entry, this.readShown(sessionId, exited, screen))
        // any read can be the one a view gets (getConversation reads too): a change it sees is announced
        // here, or the next poll compares two equal states and the view keeps a card already answered
        // (chat-gap-r3-1109, T113: main said no prompt at rev 7 while the card it had sent at rev 7 stayed)
        return this.noteState(sessionId, entry)
    }

    private readShown(sessionId: string, exited: Watched['exited'], screen = this.deps.mirror.screen(sessionId)): ShownState {
        const mirror = this.deps.mirror
        const reading = agentOf(this.deps.session(sessionId))
        const agent = drivesChat(reading) ? reading : null
        // readPrompt reads a turn in progress only from the dialog's own rows: a dialog drawn last is what the
        // agent waits on, whatever its words above it say (f7bff999 — «(esc to interrupt)» in them hid the card).
        const prompt = exited || readsOnly(reading) ? null : this.promptOn(sessionId, screen, agent ?? 'claude')
        const asked = prompt !== null || mirror.asksQuestion?.(sessionId)
        const working = !exited && asked !== true && screenShowsBusy(screen)
        return {
            prompt,
            working,
            inputShown: !exited && reading !== null && this.agentInputShown(sessionId),
            retry: working ? screenRetry(screen) : null,
            screenMode: screenAgentMode(screen),
            background: screenBackground(screen),
            suggestion: chatSuggestion(mirror.inputBox(sessionId), {
                agent,
                working,
                // a question without a card (one the Chat cannot read) still has no box to fill
                asking: asked ?? mirror.showsAwaitingInput(sessionId)
            })
        }
    }

    /** Bumps the revision when what views show (conversation id, working, mode, menu, suggestion, queue) changed. */
    private noteState(sessionId: string, entry: Watched): boolean {
        const unsent = (this.unsent.get(sessionId) ?? []).map((row) => `${row.id}:${row.message}`)
        const catchingUp = this.deps.catchingUpWith?.(sessionId)
        if (!catchingUp && entry.sentFromQueue?.length) {
            // The file can arrive one poll after catch-up ends. Keep the original send time for matching.
            const now = Date.now()
            if (entry.catchingUpWith) entry.caughtUpAt = now
            const expired = (item: { at: number }): boolean => now - Math.max(item.at, entry.caughtUpAt ?? 0) >= SENT_WAIT_MS
            if (entry.sentFromQueue.some(expired)) entry.sentFromQueue = entry.sentFromQueue.filter(item => !expired(item))
        }
        entry.catchingUpWith = catchingUp
        const info = this.deps.session(sessionId)
        const shown = entry.reshown ?? entry
        const key = JSON.stringify([entry.catchingUpWith ?? null, entry.sentFromQueue?.length ?? 0, info?.cliSessionId ?? null, this.commandsKey(sessionId, info) ?? null, shown.working, shown.inputShown === true, entry.exited ?? null, shown.retry ?? null, shown.screenMode ?? null, shown.background ?? null, shown.prompt?.signature ?? null, shown.prompt?.answerable ?? null, shown.prompt?.deleteCommandCut === true, shown.suggestion ?? null, entry.queue.map((message) => message.id), unsent, entry.queue.length > 0 ? (entry.queueHeld?.reason ?? null) : null])
        if (key === entry.lastKey) return false
        entry.lastKey = key
        this.bump(sessionId, entry)
        return true
    }

    private ensureTimer(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.pollRound(), POLL_MS)
    }

    private stopTimer(): void {
        if (!this.timer) return
        clearInterval(this.timer)
        this.timer = null
    }

    private async pollRound(): Promise<void> {
        const looks: Promise<void>[] = []
        for (const [sessionId, entry] of [...this.watched]) {
            if (!this.deps.session(sessionId)) {
                this.forget(sessionId)
                continue
            }
            // a look waits on flushes and typing: the next tick starts no second one beside it, and the other sessions go on
            if (entry.polling) continue
            entry.polling = true
            looks.push(this.pollSession(sessionId, entry)
                .catch((error) => console.error('[conversation] poll failed', sessionId, error))
                .finally(() => { entry.polling = false }))
        }
        if (this.watched.size === 0) this.stopTimer()
        await Promise.all(looks)
    }

    private async pollSession(sessionId: string, entry: Watched): Promise<void> {
        await this.refreshScreen(sessionId, entry)
        if (!this.isCurrent(sessionId, entry)) return
        const info = this.deps.session(sessionId)
        const agent = agentOf(info)
        if (entry.subscribers > 0 && info?.cliSessionId && agent) {
            try {
                this.readRecord(sessionId, agent, info.cliSessionId, info.cwd)
            } catch (error) {
                console.error('[conversation] poll read failed', sessionId, error)
            }
        }
        this.noteState(sessionId, entry)
        await this.drainQueue(sessionId, entry)
    }

    private holdQueue(sessionId: string, entry: Watched, held: { reason: string; message: string } | undefined): void {
        if (entry.queueHeld?.reason === held?.reason && entry.queueHeld?.message === held?.message) return
        entry.queueHeld = held
        this.noteState(sessionId, entry)
    }

    /** Sends the first queued message once the turn is over and the screen has been quiet. */
    private async drainQueue(sessionId: string, entry: Watched): Promise<void> {
        if (entry.queueHeld && (entry.queue.length === 0 || (!entry.behind && (entry.working || entry.prompt)))) this.holdQueue(sessionId, entry, undefined)
        // whatever the old screen says of a turn or a question: the person hears why the message waits
        if (entry.queue.length > 0 && !entry.sending && entry.behind) return this.holdQueue(sessionId, entry, { reason: SCREEN_BEHIND_CODE, message: SCREEN_BEHIND.message })
        if (entry.queue.length === 0 || entry.sending || entry.working || entry.prompt) return
        if (Date.now() - (entry.shownChangedAt ?? this.deps.mirror.lastOutputAt(sessionId)) < QUEUE_QUIET_MS) return
        if (!this.deps.hasTerminal(sessionId) || this.deps.mirror.hasExited(sessionId)) {
            for (const message of entry.queue.splice(0)) if (message.allowed?.() ?? true) this.markUnsent(sessionId, message, 'exited')
            this.bump(sessionId, entry)
            return
        }
        if (this.lanes.has(sessionId)) return
        await this.inLane(sessionId, async () => {
            const received = this.received(sessionId)
            await this.refreshScreen(sessionId, entry, true)
            if (entry.queue.length === 0 || entry.working || entry.prompt) {
                this.holdQueue(sessionId, entry, undefined)
                return
            }
            // one verdict per round: cleared and set again within it, the Chat's notice would blink on every poll
            const blocked = this.blockedReason(sessionId, entry, true)
            // the agent exited (only its shell left) or another program took its place: what was
            // written for it would run as a command there — dropped, never typed
            const front = blocked ? null : await this.agentInFront(sessionId)
            const held = blocked ?? (await this.noInputLine(sessionId, entry, front))
            if (!this.isCurrent(sessionId, entry)) return
            this.holdQueue(sessionId, entry, held?.status === 'rejected' ? { reason: held.reason, message: held.message } : undefined)
            if (held || entry.queue.length === 0) return
            // also what a device sent and lost access to since (revoked after its revoke hook ran)
            // (one that lost its sender's access is dropped, not kept for others to send)
            const kept: QueueItem[] = []
            for (const message of entry.queue) {
                if (!(message.allowed?.() ?? true)) console.warn('[conversation] dropped a queued message: its sender lost access', sessionId)
                else if (!this.stillFor(message, front)) this.markUnsent(sessionId, message, 'no_agent')
                else if (!this.sameConversation(sessionId, message)) this.markUnsent(sessionId, message, 'conversation_changed')
                else kept.push(message)
            }
            if (kept.length !== entry.queue.length) {
                entry.queue = kept
                this.bump(sessionId, entry)
                if (kept.length === 0) {
                    this.dropIfIdle(sessionId, entry)
                    return
                }
            }
            if (entry.queue[0].paused) return
            const message = entry.queue.shift()!
            entry.sending = true
            try {
                // left in the terminal's box: not queued again (typing it twice) — a «Not sent» row says where it is
                const result = await this.typeQueued(sessionId, entry, message, received, () => this.isCurrent(sessionId, entry) && (message.allowed?.() ?? true))
                if (this.isCurrent(sessionId, entry) && result.status === 'sent') await this.noteQueuedSend(sessionId, entry, message)
            } catch (error) {
                if (!this.isCurrent(sessionId, entry)) return
                // A question or a draft appeared between the check and the typing, the agent is not up yet, or the terminal was replaced: put it back and wait.
                const code = (error as { code?: string }).code
                if (code === 'awaiting_input' || code === 'input_busy' || code === AGENT_STARTING_CODE || (code === SCREEN_BEHIND_CODE && !wasTyped(error)) || this.keptByReplaced(sessionId, error)) {
                    entry.queue.unshift(message)
                    this.pauseIfUsed(sessionId, entry, error)
                }
                else if (code === 'revoked') console.warn('[conversation] dropped a queued message: its sender lost access', sessionId)
                else if (wasTyped(error) && unsentAfterTyping(code)) this.markUnsent(sessionId, message, unsentAfterTyping(code)!, code === OUTCOME_UNKNOWN_CODE ? (error as Error).message : undefined)
                else {
                    console.error('[conversation] queued send failed', sessionId, error)
                    this.markUnsent(sessionId, message, code === 'no_foreground' ? 'no_agent' : 'failed', error instanceof Error ? error.message : String(error))
                }
            } finally {
                entry.sending = false
                this.bump(sessionId, entry)
                this.dropIfIdle(sessionId, entry)
            }
        })
    }
}

function isUnsentReason(reason: string): reason is UnsentMessage['reason'] {
    return reason in UNSENT_MESSAGES
}

/** queue ids are `q<n>`: their number keeps the rows in the order they were written */
function unsentOrder(id: string): number {
    return Number(id.slice(1)) || 0
}

function senderOf(from: From): ChatSender | null {
    if (from === undefined) return null
    return typeof from === 'string' ? { origin: from, allowed: () => true } : from
}

/** Longer than this, one line goes as a paste: Claude reads a long typed line as pasted chunks and keeps the tail (ovis composer.ts TYPED_LINE_MAX, #1174). */
const TYPED_LINE_MAX = 200
/** Ctrl+K, Ctrl+U: what empties a one-row Claude input box. */
const CLEAR_INPUT_KEYS = ['\x0b', '\x15']
const BACKSPACE = '\x7f'
/** Fewest clearing rounds for Stop's returned prompt; a taller box takes one per row. They stop once the box is empty. */
const RETURNED_CLEAR_ROUNDS = 12
const CLEAR_WAIT_MS = 1500
const CLEAR_POLL_MS = 50

/**
 * The next prompt Claude suggests in dim text in its input box, for the Chat box to show in its place
 * (ba2ae0cb): only while the box is empty and wholly on screen, and the agent neither works nor asks.
 * Claude only — Codex's screen rules are not checked yet. Not masked: the terminal shows it already.
 */
export function chatSuggestion(
    box: { typed: string; suggestion?: string; clipped?: boolean } | null,
    state: { agent: ConversationAgent | null; working: boolean; asking: boolean }
): string | null {
    if (state.agent !== 'claude' || state.working || state.asking) return null
    if (!box || box.clipped || box.typed.trim() !== '') return null
    const text = box.suggestion?.trim() ?? ''
    return text === '' ? null : text
}
/** A paste or an image Claude folded into a placeholder stands for more than the box shows. */
const DRAFT_PLACEHOLDER = /\[(?:Pasted text #\d+|Image #\d+)/
/** Only Claude Code's paste placeholders («[Pasted text #1 +12 lines]»), nothing typed around them */
const DRAFT_PLACEHOLDER_ONLY = /^(?:\[Pasted text #\d+(?: \+\d+ lines?)?\]\s*)+$/
const ONE_PASTE_PLACEHOLDER = /^\[Pasted text #\d+[^\]]*\]$/
/** Claude Code 2.1.358 draws more than 800 characters, or several lines, as a paste placeholder. */
const LONGEST_UNFOLDED = 800

/**
 * The typed text the chat may offer to clear (ovis claudeClearableDraft, MIT): one row of a `❯`
 * box. Not a box clipped by the screen, not bash mode (`!` in place of `❯`, its own Backspace),
 * not a placeholder. Null otherwise.
 */
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The box holds Stop's returned prompt and nothing else (f49af50a r2): its rows read as those words (a word longer
 * than the box may be cut between rows), or it is only Claude Code's paste placeholder(s) — a Chat send needs an empty
 * box (input_busy), so right after Stop a placeholder there is the prompt that was pasted. A clipped box is not read.
 */
function holdsReturnedPrompt(box: { typed: string; typedWithCuts?: string; clipped?: boolean }, returned: string): boolean {
    if (box.clipped) return false
    const typed = squash(box.typed)
    if (!typed) return false
    if (holdsOnly(box, returned)) return true
    return DRAFT_PLACEHOLDER_ONLY.test(typed)
}

/** The box holds nothing but words that are going in: all of them or, while the person types nothing, half drawn or folded. */
function holdsOnlyGoingIn(box: Omit<InputBox, 'suggestion'>, { words, isUntouched }: WordsGoingIn): boolean {
    if (box.clipped) return false
    const [shown, going] = [box.typed, words].map((text) => text.normalize('NFD').replace(/\s/g, ''))
    if (shown === going && !box.hiddenAbove) return true
    const isFoldable = words.includes('\n') || words.length > LONGEST_UNFOLDED
    return isUntouched() && (going.startsWith(shown) || showsTailOf(box, words) || (isFoldable && ONE_PASTE_PLACEHOLDER.test(box.typed.trim())))
}

/** The conversation a draft was meant for is still the session's: an id found meanwhile (none stored yet) is the same one. */
function sameStoredConversation(before: string | null, now: string | null): boolean {
    return before === null || now === null || before === now
}

function clearableDraft(box: { typed: string; clipped?: boolean; typedRows?: number } | null): string | null {
    if (!box || box.clipped || box.typedRows !== 1) return null
    const typed = box.typed.trim()
    if (!typed || typed.startsWith('!') || DRAFT_PLACEHOLDER.test(typed)) return null
    return typed
}

function draftTarget(sessionId: string, info: ConversationSessionInfo | null): string | undefined {
    if (!info?.cliSessionId) return undefined
    return createHash('sha256').update(JSON.stringify([sessionId, agentOf(info), info.cliSessionId])).digest('hex')
}

function agentOf(info: ConversationSessionInfo | null): ChatAgent | null {
    return chatAgentOf(info?.cliToolName)
}

/** An agent the chat reads and sends to, with no card for its dialogs (answered in the terminal). */
function readsOnly(agent: ChatAgent | null): boolean {
    return agent === 'agy'
}

/** The `/` menu's wait for a remote host's list before it shows the built-ins and a «Reading skills…» line (a warm
 *  host answers in about 1 s — macmini 0.8–1.5 s). */
export const REMOTE_COMMANDS_MENU_WAIT_MS = 1_500

/** The agent whose `/` commands the menu lists. */
function commandAgentOf(info: ConversationSessionInfo | null): CommandAgent | null {
    const agent = agentOf(info)
    return listsCommands(agent) ? agent : null
}

/** The agent when the chat drives it (Claude or Codex). */
function drivenAgentOf(info: ConversationSessionInfo | null): ConversationAgent | null {
    const agent = agentOf(info)
    return drivesChat(agent) ? agent : null
}

/** A refused send whose text the terminal had already taken: typed again, it would be there twice. */
function wasTyped(error: unknown): boolean {
    return (error as { details?: { written?: unknown } }).details?.written === true
}

/** What a queued message typed into a terminal the screen stopped following is: still in the input line, or not known. */
function unsentAfterTyping(code: string | undefined): UnsentMessage['reason'] | null {
    if (code === SCREEN_BEHIND_CODE) return 'not_submitted'
    return code === OUTCOME_UNKNOWN_CODE ? 'not_known' : null
}

function rejection(error: unknown): ChatSendResult {
    const code = (error as { code?: string }).code
    if (code === SCREEN_BEHIND_CODE) return wasTyped(error) ? NOT_SUBMITTED : SCREEN_BEHIND
    const message = error instanceof Error ? error.message : String(error)
    if ((error as { details?: { windowOpen?: boolean } }).details?.windowOpen) return WINDOW_OPEN
    if (code === 'awaiting_input' || code === 'input_busy') return { status: 'rejected', reason: code, message }
    if (code === 'no_foreground') return { status: 'rejected', reason: 'no_agent', message }
    if (code === 'revoked') return REVOKED
    if (code === 'exited') return { status: 'rejected', reason: 'exited', message }
    if (code === 'not_found') return { status: 'rejected', reason: 'unknown_session', message }
    if (code === BOT_PREAMBLE_TOO_LONG_CODE) return { status: 'rejected', reason: 'too_large', message }
    return { status: 'rejected', reason: 'not_running', message }
}

/** The host's commands first, then the agent's built-ins whose name no host `/` command uses. A `$` skill or `@` agent of that name leaves the built-in. */
function withBuiltins(host: ChatCommand[], all: ChatCommand[]): ChatCommand[] {
    const names = new Set(host.filter(command => !command.trigger).map(command => command.name))
    return [...host, ...all.filter((command) => command.source === 'builtin' && !names.has(command.name))]
}
