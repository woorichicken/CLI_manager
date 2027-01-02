/**
 * The Chat view's data: one conversation read from an agent's own transcript
 * file (Claude Code `~/.claude/projects/<project>/<session>.jsonl`, Codex
 * `rollout-…-<thread>.jsonl`), plus what the live screen says (working, a
 * question menu).
 *
 * Made once in main (TranscriptReader + ConversationService) and handed out as
 * plain JSON. The desktop renderer gets it over IPC; a phone page would get the
 * same JSON over HTTP. That is why the Chat view components take a
 * `ChatTransport` prop and never call `window.api` themselves.
 *
 * The turn and part shapes follow ovis `shared/protocol.ts` (MIT, see
 * THIRD_PARTY_NOTICES.md) so its parsers carry over; only the chat's share of
 * that file is here.
 */

import type { HideRule, MessageVisibility } from './chatVisibility'
import type { PluginMentionGroup } from './plugins'
import type { ChatMac, MacMentionSetting, OpenOnMacResult } from './macMention'

import type { ChatDictation } from './dictation'
import type { StarMiss, StarredMessage, StarMoveResult, StarPick, StarResult, StarTurnRef, TurnWords } from './stars'

/** Evidence of skill activity, not a claim that the skill's workflow completed. */
export interface SkillActivity {
    name: string
    evidence: 'invocation' | 'instructions'
    status: 'requested' | 'loaded' | 'failed'
    path?: string
}

/** A background task or subagent that ended, as the agent reported it back. */
export interface TaskResult {
    id: string
    title: string
    agent: string | null
    model: string | null
    status: 'completed' | 'failed' | 'cancelled'
    duration_ms: number | null
    turns: number | null
    tool_calls: number | null
    tokens: number | null
    /** at most 16,000 characters; `result_cut` when there was more */
    result: string
    result_cut?: boolean
}

export type ToolPart = {
    kind: 'tool'
    name: string
    summary: string
    input: string
    output: string
    error?: boolean
    skill?: SkillActivity
    /** set when `output` was cut: the whole output's length (the rest stays in the file) */
    output_ref?: string
    output_size?: number
    /** pictures the call returned; the chat names them, it does not fetch them */
    images?: { media_type: string; ref: string }[]
    /** the agent's own id for the call (Claude `tool_use.id`, Codex `call_id`) */
    call_id?: string
    /** Claude: `pending` until its result, then `ok`/`error`. Codex: `pending`, then absent. */
    state?: 'pending' | 'ok' | 'error'
}

export type ConversationPart =
    /** `error`: what the agent printed when its turn ended on an API error (Claude `isApiErrorMessage`), not an answer */
    | { kind: 'text'; text: string; claudeSplitHash?: string; phase?: 'commentary' | 'final_answer'; error?: true }
    /** the agent's reasoning; folded, shown on request */
    | { kind: 'thinking'; text: string }
    | { kind: 'skill'; skill: SkillActivity }
    | ToolPart
    /** a picture in a prompt; the first version shows a placeholder, not the bytes */
    | { kind: 'image'; media_type: string; ref: string }
    /** the summary a compaction left */
    | { kind: 'compact'; text: string }
    /** what the app's text hooks added (decision 0040), each under its heading (`textHookNamesIn`) */
    | { kind: 'hook'; text: string }
    /** a message the runtime put in the user's seat (a slash command's answer, another session's message) */
    | { kind: 'notice'; text: string; source?: string; tag?: string }
    /** a `!` command the user ran without the model, and what it printed */
    | { kind: 'shell'; command: string; stdout?: string; stderr?: string }
    | { kind: 'task_result'; tasks: TaskResult[] }

export interface ConversationTurn {
    role: 'user' | 'assistant'
    ts: string | null
    /** Last recorded assistant activity, never the next user's timestamp. */
    end_ts?: string
    parts: ConversationPart[]
    /** Hashes of the verified Claude image source paths, in recorded order. */
    inputImageHashes?: string[]
    codexOriginalWords?: TurnWords
    /**
     * When the turn finished and how long it took. Claude: its turn-end record (`turn_duration`). Codex: a turn's
     * `task_complete` without an error (`duration_ms`). OpenCode: the step that finished with `stop` (`time.completed`).
     * Antigravity: the last answer's `created_at`, which is when that step started — no `ms`, and `started` so the
     * chat says «last answer», not «done» (fb-1205 ddb24d92, #295 review 4).
     */
    done?: {
        at: string
        ms?: number
        started?: true
        /** Confirmed completion without answer text. On the prompt itself if there is no assistant row. */
        noReply?: true
    }
    /** Claude's idle recap (`away_summary`) written after this answer */
    recap?: string
    /**
     * A user turn the Control API typed, not the person (ApiInputLog, fb-1128 efa3932b): `from` the sending session's
     * name, `client` the API client. Absent: the person's — or one the app could not match.
     */
    via?: { kind: 'api'; from?: string; client?: string }
    /** Claude took this message in while it worked (`queued_command`): it is in the turn that ran, and starts none. */
    queued?: true
    /** Claude sent this message out of its queue once a turn was over: it waited there, and nobody stopped the one before it to send it. */
    dequeued?: true
    /**
     * A thread's first message went with the work-session brief in front (threadBrief.ts, fb-1204 a71d6af7): the
     * parts hold the person's words only, this is the note, and the bubble says a note went with them.
     */
    threadBrief?: string
    /** A bot's first message went with the bot preamble in front (botPreamble.ts): the parts hold the person's words only. */
    botPreamble?: string
}

export type ConversationAgent = 'claude' | 'codex'

/**
 * Every agent whose conversation the chat reads. `ConversationAgent` stays the agents the chat can
 * also fork: a function typed with it cannot be handed another agent by mistake.
 * OpenCode questions have a separate screen reader and key sequence.
 */
export type ChatAgent = ConversationAgent | 'agy' | 'opencode'

/** Display names for every agent whose conversation the chat reads. */
export const CHAT_AGENT_NAMES: Record<ChatAgent, string> = {
    claude: 'Claude',
    codex: 'Codex',
    agy: 'Antigravity',
    opencode: 'OpenCode'
}

/**
 * The chat agent for a session's stored `cliToolName`, or null when the session has no Chat view.
 * Single source of truth shared by main (ConversationService, phoneSetup) and the renderer (isAgentSession).
 */
export function chatAgentOf(cliToolName: string | null | undefined): ChatAgent | null {
    return cliToolName === 'claude' || cliToolName === 'codex' || cliToolName === 'agy' || cliToolName === 'opencode' ? cliToolName : null
}

/** The agents the chat drives (see ChatAgent). */
export function drivesChat(agent: ChatAgent | null): agent is ConversationAgent {
    return agent === 'claude' || agent === 'codex'
}

/** Every Chat agent offers completions. The inserted prefix is agent-specific. */
export type CommandAgent = ChatAgent

export function listsCommands(agent: ChatAgent | null): agent is CommandAgent {
    return agent !== null
}

/** One option of a question menu read off the screen. */
export interface PromptOption {
    /** 0-based position in the menu, top to bottom */
    index: number
    /** the number the agent printed ("1."), or null for an unnumbered option */
    number: number | null
    label: string
    /** the dim line(s) under the option */
    description?: string
    /** the cursor (❯ / ›) is on this option */
    selected: boolean
    /** "Type something." — answering it types the user's own words */
    custom?: boolean
    /** a multiple-choice row: ticked on screen (`[✔]`) or not (`[ ]`); absent on a plain row */
    checked?: boolean
    /** Codex's "No … (esc)": answered with Esc, not Enter */
    escape?: boolean
}

/** `review`: Claude's "Ready to submit your answers?" after several questions · `plan`: its plan approval */
export type PromptKind = 'permission' | 'question' | 'trust' | 'menu' | 'review' | 'plan'

/** One tab of Claude's question bar (`←  ☒ Color  ☐ Fruits  ✔ Submit  →`). */
export interface PromptStep {
    label: string
    /** ☒: the question has an answer (the bar's colors, not read here, tell which tab is shown) */
    answered: boolean
    /** the bar's last tab, the review of the answers */
    submit?: true
}

/**
 * A question the agent is waiting on, read from the live screen (not the
 * transcript). `signature` names exactly this menu: an answer carries it back,
 * and main refuses to send keys when the screen no longer shows the same menu.
 */
export interface PromptMenu {
    agent: ConversationAgent | 'opencode'
    kind: PromptKind
    /** the question line ("Do you want to proceed?") */
    question: string
    /** lines above the question worth showing (the command, the tab title) */
    context: string[]
    options: PromptOption[]
    /** several options can be ticked (`PromptOption.checked`) */
    multi: boolean
    /**
     * A multiple choice's unnumbered row under its typed answer: "Next" (more questions follow) or
     * "Submit". `after`: the option it is drawn under (the cursor passes it between that one and the next).
     */
    submitRow?: { label: string; selected: boolean; after: number }
    /** the question bar of several questions, in order */
    steps?: PromptStep[]
    /**
     * The highlighted option's preview (AskUserQuestion options that carry one — 2.1.322+): the rows of the
     * box Claude draws to the right of the options, without the box's own edges, as the terminal shows them.
     */
    preview?: string[]
    /**
     * The card can send keys for this menu. False when the screen layout is one
     * this app has no captured copy of (Codex's folder trust, an unknown multiple
     * choice): the card then only offers "Answer in Terminal".
     */
    answerable: boolean
    deleteCommandCut?: true
    /** Main only, no view is sent it: a plan approval's rows on screen, all of them or not, and the end of its file's name. */
    plan?: { whole: boolean; rows: string[]; first: boolean; last: boolean; fileNameEnd: string | null }
    /** This dialog whichever option is highlighted — a hash, like `signature`: the words may carry a key. */
    dialog: string
    signature: string
}

/** The model the conversation runs on, read from its own records (ovis `ConversationMetadata`). */
export interface ConversationMeta {
    /** the model id as the agent recorded it (`claude-opus-…`, `gpt-…`), or the words of a `/model` change not yet answered on */
    model: string | null
    /** reasoning effort / thinking level as recorded (Claude 2.1.3xx `effort`, Codex `turn_context.effort`); null when not recorded */
    effort: string | null
    /**
     * How much of the model's context the last request filled, in tokens. `window` is the model's
     * context size when the record says it (Codex `model_context_window`); Claude's records do not.
     */
    context?: { used: number; window: number | null }
    /**
     * The agent's permission or sandbox mode in the chat's short words (`bypass`, `plan`, `workspace write`).
     * Absent or null: the agent's default, which says nothing. Claude: the screen's row under the box when it
     * shows one, else what the last prompt recorded (`permissionMode`); Codex: its turn_context.
     */
    mode?: string | null
    /**
     * What runs in the background, as Claude's row under its input box counts it (`· 1 shell · ← 2 agents`).
     * Screen only — the records do not keep a running count (fb-1110 a0ba98c4). Absent: the row shows none.
     */
    background?: { shells: number; agents: number }
}

/**
 * One background command or subagent of a Claude session, read from its transcript (ovis BackgroundTasks:
 * `transcript/backgroundTasks.ts`). `lost`: the transcript never said it ended, but Claude's own count
 * under its input box no longer holds it.
 */
export interface BackgroundTask {
    id: string
    kind: 'shell' | 'agent'
    /** a command's description (else the command), a subagent's description (else its type) */
    title: string
    /** the subagent's type (`Explore`, `general-purpose`); null for a command */
    agent: string | null
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'lost'
    startedAt: string | null
    endedAt: string | null
}

/** What the background chip's list shows: running first (oldest first), then what ended in the last day. */
export interface BackgroundTaskList {
    tasks: BackgroundTask[]
    /** running that Claude counts but the transcript does not show yet (a call just made) */
    moreRunning: number
    /** the Mac's clock, so a phone counts elapsed time on it */
    serverTime: string
}

/** A message sent from the chat while the agent worked, waiting for the turn to end. */
export interface QueuedMessage {
    id: string
    text: string
}

/** The app's copy of the screen is behind the terminal, so nothing is typed by it: the API's code, and why a queued message waits (`queueHeld`). */
export const SCREEN_BEHIND_CODE = 'screen_behind'
export const SUBMISSION_COVERED = 'A question or menu appeared after Enter. Could not confirm submission. Check the input box after answering it.'

/**
 * A queued message that did not go when its turn came (019248e1): typed but left in the agent's input box,
 * or its agent or conversation gone. Kept with the reason until the person retries (`sendQueuedNow`, the
 * guarded send) or discards it (`discardQueued`) — never typed again on its own.
 */
export interface UnsentMessage extends QueuedMessage {
    /**
     * `left_input`: it was `not_submitted`, and then left the terminal's input line — sent from the terminal, or
     * cleared there. Retry is refused (it could go twice); Edit or Copy brings it back if it was cleared.
     * `not_known`: it was typed, and whether it went in could not be confirmed. Retry is refused too.
     */
    reason: 'not_submitted' | 'not_known' | 'left_input' | 'no_agent' | 'conversation_changed' | 'exited' | 'failed'
    message: string
}

/** An agent that cannot reach its API and retries inside the turn: why, and which try of how many when it says. */
export interface AgentRetry {
    reason: string
    attempt?: number
    of?: number
}

/** A retry in one line, without its countdown: `Retrying 6/10 — Can't reach the API server …`. */
export function retryWords(retry: AgentRetry): string {
    const attempt = retry.attempt === undefined ? '' : retry.of === undefined ? ` ${retry.attempt}` : ` ${retry.attempt}/${retry.of}`
    return `Retrying${attempt} — ${retry.reason}`
}

export interface ConversationReadOptions {
    work?: boolean
}

export interface WorkTurnInfo {
    lastHumanAt?: number
    previousHumanTurnAt?: number
    previousAskAt?: number
    unknown: boolean
    senderPending?: true
    asks: boolean
    via?: ConversationTurn['via']
}

export interface ConversationSnapshot {
    work?: WorkTurnInfo
    sessionId: string
    /** the session's sidebar name (an answer's «Copy for agent» names it — fb-1123 45127b82) */
    sessionName?: string
    /**
     * The agent runs on another machine (decision 0018): its paths are that machine's, so they are not
     * links here, and nothing that would start on this Mac (Reply in thread, attachments) is offered.
     */
    remoteHost?: string
    /** That machine's name, while the turns here have been behind its conversation for some seconds (decision 0028). */
    catchingUpWith?: string
    /** the session's working folder: relative paths in the chat resolve against it */
    cwd?: string
    /** the home folder of the Mac running the agent: `~/` paths resolve against it */
    home?: string
    /** which agent's transcript; null when the session has no conversation linked yet */
    agent: ChatAgent | null
    /** the agent's own id for the conversation these turns are of (absent on a phone) */
    conversationId?: string
    /** Opaque across transports, stable for one conversation in this session. */
    draftTarget?: string
    /** Opaque: changes when the `/` · `$` list is another one (a Codex conversation on another machine, by its folder and home). */
    commandsKey?: string
    /** why there is nothing to show (no conversation id, file not found, read failed) */
    unavailable?: 'no-conversation' | 'not-found' | 'read-failed'
    /**
     * The agent has drawn its input line (Claude's box, Codex's `›`): it is up, whether or not its conversation file
     * exists yet — a `--fork-session` child writes none until its first message (fb-1220 2025aa5c)
     */
    inputShown?: boolean
    /** the last `limit` turns, oldest first */
    turns: ConversationTurn[]
    /** turns the file holds in all (after a /clear: since it) */
    totalTurns: number
    /** the file was too big to read whole: the first turns are missing */
    truncated: boolean
    /** the agent's screen shows a turn in progress */
    working: boolean
    /**
     * The terminal's program ended: nothing typed here reaches anyone. `host`: the terminal host took the shell down,
     * and Enter in the terminal starts a new one there; `shell`: it ended on its own. Absent: it runs (or an older Mac).
     */
    exited?: 'shell' | 'host' | 'resumable'
    /** the agent cannot reach its API and retries inside the turn (still working); absent when it does not */
    retry?: AgentRetry
    /** a question menu on screen, or null */
    prompt: PromptMenu | null
    /**
     * Claude's dim next-prompt suggestion while its input box is empty, the agent idle and nothing asked
     * (ba2ae0cb): the Chat box shows it in place of its placeholder, and Tab or Use fills it in. Absent or
     * null: none to show.
     */
    suggestion?: string | null
    /** messages sent from the chat while the agent worked, waiting for the turn to end, oldest first */
    queued: QueuedMessage[]
    sentFromQueue?: (QueuedMessage & { at: number })[]
    /**
     * Why the queue waits although the agent neither works nor asks: what blocks its first message now (the terminal's
     * input line holds text, a question with no card, …). Absent once it can go.
     */
    queueHeld?: { reason: string; message: string }
    /** queued messages that did not go, oldest first (absent from a Mac that predates them) */
    unsent?: UnsentMessage[]
    /** model · effort · context, from the transcript; null before the first answer records them */
    meta: ConversationMeta | null
    /** bumps on every change, so a subscriber can skip a fetch it already has */
    revision: number
    /**
     * The last queued message that went out (on its own or by Send now) as a terminal-only `/` command:
     * what it opens (a picker, a panel) shows only in the terminal, so a view that sees a new `id` here
     * after it opened shows the terminal. A send typed at once is switched by the view itself.
     */
    terminalOpened?: { id: string; command: string } | null
}

/**
 * The command to show the terminal for, when `text` is a terminal-only `/` command the agent offers
 * (`terminal: 'always'`, or `'bare'` sent with no argument); null otherwise.
 */
export function terminalCommand(text: string, commands: ChatCommand[]): string | null {
    const match = /^\/([\w:.-]+)(\s+\S[\s\S]*)?$/.exec(text.trim())
    if (!match) return null
    const command = commands.find((item) => item.trigger === undefined && item.name === match[1])
    if (!command?.terminal) return null
    return command.terminal === 'always' || !match[2] ? `/${match[1]}` : null
}

export type ChatSendResult =
    /** `notice`: sent, but how it went is not known (another Mac's answer was lost) — say it, keep no draft to send twice. */
    | { status: 'sent'; notice?: string }
    /** the agent was working: main sends it when the turn ends. `notice`: it waits for something else — say that instead. */
    | { status: 'queued'; notice?: string }
    /**
     * `not_submitted`: typed and Enter pressed, but the text is still in the agent's input box.
     * `no_agent`: only the shell is left in the terminal (or another program took the agent's place).
     */
    | {
          status: 'rejected'
          reason: 'awaiting_input' | 'input_busy' | 'not_running' | 'exited' | 'empty' | 'too_large' | 'unknown_session' | 'not_submitted' | 'no_agent' | 'revoked' | 'conversation_changed' | 'agent_starting' | 'no_input_line'
          message: string
          /**
           * `input_busy`: the text in the agent's input box, when the chat may offer to clear it — one
           * row of typed text in Claude's box (ChatSendOptions.clearDraft). Absent otherwise.
           */
          draft?: string
          currentTarget?: string | null
      }

/**
 * Chat → Terminal (4b9cb0c2): the chat's unsent text put in Claude's input box without Enter.
 * `busy`: the box already holds text (`draft`, when one row) — nothing was written over it.
 */
export type DraftToTerminalResult =
    | { status: 'placed' }
    | { status: 'busy'; draft?: string }
    | { status: 'refused'; reason: 'awaiting_input' | 'screen_behind' | 'not_running' | 'no_agent' | 'revoked' | 'empty' | 'too_large' }
    | { status: 'unsupported' }

/**
 * Terminal → Chat (4b9cb0c2): a one-row draft in Claude's input box, moved out of it. `left`: the box
 * holds more than one row (or a paste, bash mode) — it stays in the terminal, the chat only says so.
 * `screen_behind`: whether it holds any is not known.
 */
export type DraftFromTerminalResult =
    | { status: 'moved'; text: string }
    | { status: 'left'; reason: 'several_lines' | 'kept' | 'not_cleared' | 'screen_behind' }
    | { status: 'empty' }
    | { status: 'unsupported' }

export interface ChatSendOptions {
    /**
     * Empty the agent's input box first — only while it still holds exactly this text (the draft a
     * refusal reported and the person agreed to clear). Otherwise refused, with the box's text now.
     */
    clearDraft?: string
    /** An explicit null confirms a conversation with no known ID. Older callers omit the field. */
    draftTarget?: string | null
}

export const DRAFT_TARGET_CHANGED = 'The conversation changed. Send again to send here.'

export function chatSendOptions(value: unknown): ChatSendOptions {
    if (!value || typeof value !== 'object') return {}
    const { clearDraft, draftTarget } = value as ChatSendOptions
    return {
        ...(typeof clearDraft === 'string' ? { clearDraft } : {}),
        ...(typeof draftTarget === 'string' || draftTarget === null ? { draftTarget } : {})
    }
}

export type InterruptResult =
    | { status: 'stopped' }
    | { status: 'rejected'; reason: 'not_working' | 'not_running' | 'not_stopped' | 'revoked'; message: string }

/**
 * «Fork into a new session» on one of the agent's replies: a new session in the same workspace, with the
 * same agent, listed under this one (Related «Opened»), opened behind the current one.
 * `whole`: the agent's own fork of the conversation (Claude `--resume … --fork-session`, Codex `fork`) —
 * the replies after this one come along too. `excerpt`: a fresh agent whose first message is the last
 * turns up to this reply, copied from the transcript (not a summary), then the person's words.
 */
export type ChatForkScope = 'whole' | 'excerpt'

/** Where a reply thread came from: what its own Chat needs to start at the fork. */
export interface ThreadOrigin {
    parentId: string
    parentName: string
    /** Epoch ms: turns before it were copied from the parent. */
    forkedAt: number
}

/** A fork tied to one answer; main supplies the live screen state and activity time. */
export interface ChatThread {
    childId: string
    name: string
    turnTs: string | null
    turnIndex?: number
    /** Epoch ms the fork relation opened; inherited parent turns precede this time. */
    forkedAt: number
    status: 'working' | 'waiting' | 'idle'
    lastActivityAt: number
    /** the child's turns since the fork (the person's and the agent's); absent while its transcript is unread */
    replies?: number
}

/** One row of the sidebar's Threads list: a thread of any parent, with where it came from. */
export interface ChatThreadEntry extends ChatThread {
    parentId: string
    parentName: string
    /** the parent session's workspace name; empty when the session is in none */
    workspaceName: string
    /** the parent reply it branched from, as the thread panel quotes it; empty while unreadable */
    quote: string
}

export interface ChatForkRequest {
    /**
     * the reply's place among all the conversation's turns (0 = the first of `totalTurns`). Absent (the
     * Control API's default): the latest reply of the agent.
     */
    turnIndex?: number
    /** that turn's `ts` as the view showed it: main forks only while the same turn is at that place. Absent: not checked */
    turnTs?: string | null
    scope: ChatForkScope
    /** what the person wrote for the new session (may be empty) */
    message: string
    /** quote this reply above the message (`whole`; the excerpt ends with it anyway) */
    quote: boolean
}

export type ChatForkResult =
    | {
          status: 'forked'
          sessionId: string
          name: string
          /** the first message went in (false: there was none, or it could not be typed — `note` says why) */
          messageSent: boolean
          messagePending?: true
          /** there was one, and no part of it was typed or given to the agent */
          messageUnsent?: true
          note?: string
      }
    | {
          status: 'rejected'
          /** `not_known`: no answer came, so the thread may have started */
          reason: 'no_conversation' | 'turn_changed' | 'unknown_session' | 'too_large' | 'revoked' | 'failed' | 'not_known'
          message: string
      }

/** What a picked or pasted file became: a path the agent can read (`@path` in the message). */
export type AttachResult =
    | { status: 'attached'; path: string }
    | { status: 'rejected'; reason: 'too_large' | 'unreadable' | 'not_running'; message: string }

/** One `/` command the session's agent offers, for the composer's completion menu. */
export interface ChatCommand {
    /** without the leading `/` (Claude `review`, `plugin:skill`; Codex `prompts:name`) */
    name: string
    description: string
    /**
     * where it comes from, for the menu's groups. `notice` is no command: a line the menu shows above the
     * commands (a remote host's skills could not be read), never chosen or typed.
     */
    source: 'builtin' | 'skill' | 'command' | 'project' | 'prompt' | 'notice'
    /** Inserted prefix for Codex and OpenCode skills. Defaults to `/`. */
    trigger?: '$' | '@'
    /**
     * Only the terminal can show what it opens (a panel, a picker): the chat shows the terminal after
     * sending it — `always`, or only when sent `bare` (no argument).
     */
    terminal?: 'always' | 'bare'
    /** how often the agent ran it, by its own count (Claude's `skillUsage`) — the menu's order (d50fe2b7) */
    uses?: number
}

/** How a session on the `@` menu relates to the one being typed in (the Related window's groups). */
export type SessionMentionRelation = 'below' | 'beside' | 'above' | 'also'

/** One session the composer's `@` menu offers to name in a message (89755e23). */
export interface SessionMention {
    id: string
    name: string
    /** the workspace's name, shown dim beside the session's */
    workspace: string
    /** absent for a session with no relation to this one */
    relation?: SessionMentionRelation
    /** the session is a bot's (this Mac's, or another Mac's shown here) */
    bot?: true
}

/** The chat's own preferences (Settings › Chat), handed to the view as a prop. */
export interface ChatPreferences {
    /** Enter sends (Shift+Enter breaks the line); off: Enter breaks the line and ⌘/Ctrl+Enter sends. Default on. */
    enterSends?: boolean
    /** Show one-tap replies over the empty box. Default off, as in ovis. */
    showQuickReplies?: boolean
    /** The replies, in order. Default: continue · yes · no · retry. */
    quickReplies?: string[]
    /**
     * A colour per reply, keyed by the reply's text (report 93bd4834). Kept beside `quickReplies`, which stays
     * a list of strings so builds and phone pages from before read it unchanged. No key: the plain chip.
     */
    quickReplyColors?: Record<string, QuickReplyColor>
    /** A touch screen: Return sends too (the phone's own setting). Default off — Return breaks the line. */
    returnSendsOnTouch?: boolean
    /** Keep the person's last message on top of the chat once it has scrolled away. Default off. */
    pinLastMessage?: boolean
    /** A path the chat names opens in the app's preview; off: in the Mac's default app. Default on. */
    openFilesInApp?: boolean
    /**
     * Keep a log of dictation on this Mac: the words heard next to the message sent (`userData/dictation-log/`,
     * 30 days). Default off — decision 0012.
     */
    dictationLog?: boolean
    /** With the log on, also keep each run's sound (7 days). Default off. */
    dictationLogAudio?: boolean
    /** Language locale for Chat dictation (e.g. "en_US", "ko_KR"). Absent/empty: follow Mac language. */
    dictationLocale?: string
    /**
     * Every work block starts folded, the running one too — only one that waits on the person opens
     * (fb 4c6ea086). Off: the running block opens, as in ovis by default. Default on.
     */
    foldWork?: boolean
    /** Settings › Chat «Show progress reports» (`UserSettings.showProgressReports`): the agent's words between steps stand outside the work blocks. */
    progressReports?: boolean
    /** Settings › Chat «Send to a Mac» (`UserSettings.macMention`) */
    macMention?: MacMentionSetting
    /** Settings › Chat «Show documents in the chat» (`UserSettings.showDocumentsInChat`): an HTML document an answer names is drawn under it. */
    inlineDocuments?: boolean
    /**
     * Messages the Control API typed — another session, Autocron, an AI outside the app — and the agent's answers to
     * them (efa3932b r2): `'dim'` shows them faded under «From <session>», `'hide'` leaves them out of the chat. «Mine»
     * leaves them out either way. Default dim.
     */
    otherSessionMessages?: 'dim' | 'hide'
    messageVisibility?: Partial<MessageVisibility>
    hideRules?: HideRule[]
}

/** What the Chat follows of the app's settings; a setting of its own beside `chat` joins it here. */
export function chatPreferencesOf(settings: { chat?: ChatPreferences; showProgressReports?: boolean; macMention?: MacMentionSetting; showDocumentsInChat?: boolean }): ChatPreferences {
    return { ...settings.chat, progressReports: settings.showProgressReports === true, macMention: settings.macMention, inlineDocuments: settings.showDocumentsInChat === true }
}

export const DEFAULT_QUICK_REPLIES = ['continue', 'yes', 'no', 'retry']

/** The chat shows this many quick replies at most. */
export const MAX_QUICK_REPLIES = 8

/** The list as Settings › Chat saves it: trimmed, without blanks or repeats, cut at the most the chat shows. */
export function cleanQuickReplies(replies: readonly string[]): string[] {
    return [...new Set(replies.map((reply) => reply.trim()).filter(Boolean))].slice(0, MAX_QUICK_REPLIES)
}

/**
 * A list edited here and changed elsewhere since `before`: what either side added or removed counts. The order is the
 * one that moved — `edited`'s, unless the other side reordered the entries it kept.
 */
export function mergeEditedList(edited: readonly string[], saved: readonly string[], before: readonly string[]): string[] {
    const without = (list: readonly string[], other: readonly string[]): string[] => list.filter((entry) => !other.includes(entry))
    const inBoth = (list: readonly string[], other: readonly string[]): string => JSON.stringify(list.filter((entry) => other.includes(entry)))
    const carry = (onto: readonly string[], to: readonly string[]): string[] => {
        const removed = without(before, to)
        const out = onto.filter((entry) => !removed.includes(entry))
        for (const entry of without(to, before)) {
            if (out.includes(entry)) continue
            const above = to.slice(0, to.indexOf(entry)).reverse().find((candidate) => out.includes(candidate))
            out.splice(above === undefined ? 0 : out.indexOf(above) + 1, 0, entry)
        }
        return out
    }
    return inBoth(before, saved) === inBoth(saved, before) ? carry(edited, saved) : carry(saved, edited)
}

/** The fixed colours a quick reply chip can take — chat.css holds each one's text, border and fill per theme. */
export const QUICK_REPLY_COLORS = ['blue', 'green', 'amber', 'red', 'purple', 'pink', 'teal'] as const
export type QuickReplyColor = (typeof QUICK_REPLY_COLORS)[number]

/** The reply's colour, or undefined — a value this build does not know (a newer build's) draws the plain chip. */
export function quickReplyColorOf(colors: Record<string, string> | undefined, reply: string): QuickReplyColor | undefined {
    const color = colors?.[reply]
    return (QUICK_REPLY_COLORS as readonly string[]).includes(color ?? '') ? (color as QuickReplyColor) : undefined
}

/** Colours of the replies still on the list; the rest are dropped so the store does not collect stale keys. */
export function keepQuickReplyColors(colors: Record<string, QuickReplyColor> | undefined, replies: string[]): Record<string, QuickReplyColor> | undefined {
    if (!colors) return undefined
    const kept = Object.fromEntries(replies.filter((reply) => quickReplyColorOf(colors, reply)).map((reply) => [reply, colors[reply]]))
    return Object.keys(kept).length > 0 ? kept : undefined
}

/** A file is attached by its path; one the app has to store first (a pasted picture) may be this big. */
export const MAX_ATTACH_BYTES = 32 * 1024 * 1024

/**
 * `getImage` ref for a picture the person attached from the chat (1c521ddd): the app's own stored file
 * (`@<tmp>/climanager-chat/…`), drawn in their bubble. Main reads it only when this conversation names it.
 */
export const ATTACHMENT_IMAGE_REF = 'attachment:'

/** The longest message the chat sends (main refuses longer). */
export const MAX_CHAT_TEXT_LENGTH = 100_000

export type PromptAnswer =
    | { signature: string; optionIndex: number }
    | { signature: string; customText: string }
    /** a multiple choice: the rows to leave ticked (and words for its typed row), then on to the next step */
    | { signature: string; optionIndices: number[]; customText?: string }

export type PromptAnswerResult =
    | { status: 'answered' }
    | { status: 'rejected'; reason: 'prompt_changed' | 'not_answerable' | 'bad_answer' | 'not_running' | 'revoked'; message: string }

/**
 * What a Chat view needs from wherever it runs: read turns, hear about changes,
 * send a message, answer a card. Electron fills it with IPC
 * (`renderer/src/utils/electronChatTransport.ts`); a phone page would fill it
 * with fetch + WebSocket. Chat view components take it as a prop.
 */
/**
 * How a click on a file the chat names asked for it: a plain click previews it in the app, ⌘-click opens it
 * outside (a web page in the browser through Artifact Dock, anything else in the Mac's own app), ⌥-click puts a
 * web page beside the session in split view (VS Code's 「open to the side」).
 */
export type ChatOpenMode = 'preview' | 'outside' | 'beside' | 'local-preview'
export type LocalPreview = 'preview' | 'source'

/** A document opened for the chat: `path` is this Mac's file, `url` its address in the sandboxed frame. */
export type ChatDocumentResult =
    | { status: 'ok'; path: string; url: string; size: number }
    /** over the caller's `maxBytes`: nothing was drawn, nor copied from another machine */
    | { status: 'large' }
    | { status: 'refused'; message: string }

export interface ChatDocumentRequest {
    /** The answer that names it: a remote file is copied once per answer, so a later answer gets the file as it is then. */
    answeredAt: string
    maxBytes: number | null
}

/** The starred messages, kept by the app. */
export interface ChatStars {
    /** every star, newest first; the same array until one changes */
    list(): readonly StarredMessage[]
    subscribe(onChange: () => void): () => void
    star(sessionId: string, turn: StarTurnRef): Promise<StarResult>
    unstar(starId: string): Promise<StarResult>
    /** the person's own line on a star; empty takes it off */
    note(starId: string, text: string): Promise<StarResult>
    /** the star this session's Chat was asked to show, until it is taken */
    wanted(sessionId: string): StarredMessage | null
    subscribeWanted(sessionId: string, onChange: () => void): () => void
    /** the wanted star was shown, or `miss` says why it could not be */
    settle(starId: string, miss?: StarMiss): void
    picking(): StarPick | null
    subscribePicking(onChange: () => void): () => void
    pick(turn: StarTurnRef): Promise<StarMoveResult>
    endPicking(sessionId: string): void
}

export interface ChatTransport {
    /** Stars on the turns. Absent (a phone, for now): no star button. */
    stars?: ChatStars
    getConversation(sessionId: string, limit?: number): Promise<ConversationSnapshot>
    /** Calls `onChange` whenever the conversation, the working state or the question changes. */
    subscribe(sessionId: string, onChange: (revision: number) => void): () => void
    send(sessionId: string, text: string, options?: ChatSendOptions): Promise<ChatSendResult>
    /** Drops every queued message. */
    cancelQueued(sessionId: string): Promise<void>
    /**
     * Drops one queued message (or a «Not sent» one). True when it was still queued and is withdrawn now;
     * false when it had already gone to the agent. Rejects when the request did not get through.
     */
    discardQueued(sessionId: string, id: string): Promise<boolean>
    /**
     * Sends one queued message now, while the agent still works (the agent decides when it reads it). For a
     * «Not sent» one (`ConversationSnapshot.unsent`) it is Retry: the guarded send, the row kept when refused.
     */
    sendQueuedNow(sessionId: string, id: string): Promise<ChatSendResult>
    /** Chat → Terminal: the unsent text into Claude's input box, without Enter (4b9cb0c2). Absent: not offered. */
    placeDraftInTerminal?(sessionId: string, text: string): Promise<DraftToTerminalResult>
    /** Terminal → Chat: a one-row draft out of Claude's input box (4b9cb0c2). Absent: not offered. */
    /**
     * `returned`: the prompt Stop sent back (682ea4de) — the box may hold it across rows or as a paste placeholder,
     * which a plain draft move leaves (f49af50a r2); those words come back whole.
     */
    takeTerminalDraft?(sessionId: string, returned?: string): Promise<DraftFromTerminalResult>
    /** Stops the agent's turn (Esc to its terminal) — refused unless its screen shows a turn in progress. */
    interrupt(sessionId: string): Promise<InterruptResult>
    answerPrompt(sessionId: string, answer: PromptAnswer): Promise<PromptAnswerResult>
    /** A file to mention in a message: its own path when it has one, else stored by the app first. */
    attachFile(sessionId: string, file: File): Promise<AttachResult>
    /** A picture the transcript holds (`ref` from an image part or a tool's `images`), as a data: URL. */
    getImage(sessionId: string, ref: string): Promise<string | null>
    /** The whole output of a tool whose output the chat cut (`output_ref`). */
    getToolOutput(sessionId: string, ref: string): Promise<string | null>
    /** The `/` commands the session's agent offers. */
    listCommands(sessionId: string): Promise<ChatCommand[]>
    /** The background commands and subagents the session runs, for the chip's list (ovis BackgroundTasks). */
    listBackgroundTasks(sessionId: string): Promise<BackgroundTaskList>
    /** Files under the session's folder whose name or path matches, as paths relative to it. `ended`: nobody waits for them any more. */
    searchFiles(sessionId: string, query: string, ended?: AbortSignal): Promise<string[]>
    /**
     * The sessions the `@` menu offers, related ones first (89755e23). The phone asks main, which builds the same
     * list from the stored values (phoneMentions.ts). Absent: the menu lists files only.
     */
    listSessionMentions?(sessionId: string, query: string): Promise<SessionMention[]>
    /**
     * Plugins' `@` groups (decision 0016), in install order. The phone asks its Mac for them (`plugin-mentions`).
     * Absent: the menu has no plugin rows. Each plugin answers within PLUGIN_MENTION_TIMEOUT_MS or is left out for that keystroke.
     */
    listPluginMentions?(sessionId: string, query: string, trigger?: string): Promise<PluginMentionGroup[]>
    /** The characters besides `@` that open a plugin's menu (`mentions.trigger`), and a call when that set may change. */
    listPluginTriggers?(): Promise<string[]>
    onPluginTriggersChanged?(callback: () => void): () => void
    /**
     * Shows a file the chat names (absolute, or relative to the session's folder), at a line when given.
     * `mode` is how the click asked for it (⌘-click: outside the app, ⌥-click: beside the session); a phone ignores it.
     */
    openFile(sessionId: string, path: string, line?: number, mode?: ChatOpenMode, hostPath?: string): void
    /**
     * An HTML document an answer names, ready to be drawn in the chat (decision 0013): `path` as the chat resolved it, the
     * host's in a remote session's chat (`remote` — copied here first). Absent (a phone): documents stay links.
     */
    openDocument?(sessionId: string, path: string, request: ChatDocumentRequest, remote: boolean): Promise<ChatDocumentResult>
    /**
     * A remote session's chat (decision 0026 · 0018): copies a file the conversation names from the host to this Mac, to
     * be shown with openFile.
     */
    fetchRemoteFile?(sessionId: string, path: string, line?: number): Promise<RemoteFileResult>
    remoteAttachmentUrl?(sessionId: string, path: string): Promise<string | null>
    openRemoteFile?(sessionId: string, path: string, line?: number): void
    /** A remote session's chat: writes an attached file on the host and answers the host's path. Absent: attaching is refused there. */
    uploadRemoteAttachment?(sessionId: string, file: File): Promise<AttachResult>
    /** Opens a web address outside the app. */
    openLink(url: string): void
    /** Opens a web address in the app's Browser tab (653bead0). Absent (a phone): no such item. */
    openLinkInApp?(sessionId: string, url: string): void
    /**
     * The chat's right-click menu on a picked path (62653864) — the terminal's «Reveal in Finder» and «Open in
     * Editor». `path` as the person picked it (relative to the session's folder, `~/`, `:12` after it). Absent
     * (a phone): no such items.
     */
    revealPath?(sessionId: string, path: string): Promise<boolean>
    /**
     * Opens Settings › Chat (the Mac app) — where «Messages from other sessions: Hide» is turned off. Absent (a phone):
     * the chat names the setting and offers no button.
     */
    openChatSettings?(): void
    addHideRule?(rule: HideRule): Promise<boolean>
    openPathInEditor?(sessionId: string, path: string): Promise<boolean>
    /** «Fork into a new session» from one reply (ChatForkRequest). Absent: no Fork button. */
    fork?(sessionId: string, request: ChatForkRequest): Promise<ChatForkResult>
    /** Threads anchored to this session's answers. Absent on transports without thread chips. */
    getThreads?(sessionId: string): Promise<ChatThread[]>
    subscribeThreads?(sessionId: string, onChange: () => void): () => void
    /**
     * `&Mini …` (63b0b7c9): the remote hosts, a call when they change, and a session on one with the task as its first
     * message. Absent on a phone: it opens no sessions (decision 0009).
     */
    listMacs?(): Promise<ChatMac[]>
    onMacsChanged?(callback: () => void): () => void
    openOnMac?(sessionId: string, macId: string, task: string): Promise<OpenOnMacResult>
    /** Speech to text into the message box (the Mac app). Absent: no mic button — a phone has its keyboard's. */
    dictation?: ChatDictation
}

/** How many turns a Chat view asks for first. */
export const CHAT_TURN_LIMIT = 200
/** A local echo waits a full minute after submission or the end of remote catch-up, whichever is later. */
export const SENT_WAIT_MS = 60_000
/** …and the most it can be given, however many it asks for. */
export const CHAT_TURN_MAX = 2000

/**
 * The phone's first page, and each «Show earlier» after it (fb-1110 3회차). 20 turns is about ten prompts —
 * ovis' first page (`refs/ovis` src/lib/settings.ts:349). Measured on a 16MB transcript (an anonymised
 * copy): the reader holds 39 turns there, so 40 would cut nothing; 20 turns are 178KB instead of 625KB
 * (36KB instead of 130KB gzipped).
 */
export const PHONE_CHAT_TURN_PAGE = 20

/** The program currently owning the terminal's input. pid/argv are internal command fallbacks. */
export interface AgentConversationFront {
    kind: 'shell' | 'claude' | 'codex' | 'other' | 'none' | 'unknown'
    runningId: string | null
    startedAt: number | null
    pid?: number
    argv?: string
    /** the running Claude's configuration folder, when it is not the app's own */
    claudeConfigDir?: string
}

export interface AgentConversationLink {
    sessionId: string
    name: string
}

export interface AgentConversationItem {
    agent: ConversationAgent
    id: string
    startedAt: number
    updatedAt: number
    firstMessage: string
    bytes: number
    startedHere: boolean
    /** the one the agent in front is on now: first in the list */
    running: boolean
    linkedTo: AgentConversationLink | null
}

export interface AgentConversationList {
    cwd: string
    front: Pick<AgentConversationFront, 'kind' | 'runningId' | 'startedAt'>
    current: { agent: ConversationAgent; id: string } | null
    items: AgentConversationItem[]
    truncated: boolean
}

/** Without `id`: the conversation the agent in front is on. */
export interface AgentConversationConnectInput {
    agent?: ConversationAgent
    id?: string
    resume?: boolean
    force?: boolean
}

export interface AgentConversationConnectResult {
    status: 'connected'
    /** Manual connect prepares a line only; true requires a separately observed running process. */
    resumed: boolean
    /** The resume command was typed without Enter. The terminal user or API caller submits it. */
    typed: boolean
    cliCommand: string
}

/** IPC cannot carry custom Error properties, so failures cross the bridge as data. */
export interface AgentConversationFailure {
    error: {
        code: string
        message: string
        runningId?: string | null
        linkedTo?: AgentConversationLink
    }
}

export type RemoteFileResult =
    | { status: 'ok'; path: string; hostPath: string; host: string }
    | { status: 'refused'; reason: 'not_remote' | 'bad_path' | 'not_mentioned' | 'protected' | 'missing' | 'not_file' | 'too_large' | 'unreadable' | 'unreachable'; message: string; localPath?: string }
