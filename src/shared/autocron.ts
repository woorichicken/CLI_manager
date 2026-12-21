import type { MissedPolicy } from './cron'

/**
 * Autocron — jobs CLI Manager starts on a schedule, shown in the Loop tab's «Autocron»
 * and reachable over the Control API (`/v1/crons`).
 *
 * Two modes for an agent job:
 * - new:    open a fresh session with `agent` (or a saved template) in `cwd` and type `prompt`
 * - attach: type `prompt` into a promoted /loop session (Loop Dashboard), keeping its context
 * - bot:    wake a bot with `prompt` (BotService.wake — its session, or one opened in its home). A bot's
 *           session is a person's lead: it is never hidden or closed by Autocron.
 */
export type CronMode = 'new' | 'attach' | 'bot'

export interface CronMissed {
    policy: MissedPolicy
    /** For `once`: a missed run older than this is not caught up (it is marked expired). */
    withinMinutes: number
}

export interface CronJob {
    id: string
    name: string
    enabled: boolean
    /** Five-field cron expression, Mac local time (see shared/cron.ts). */
    schedule: string
    mode: CronMode
    /** mode new: the program to start — a command such as `claude` / `codex`, unless `template` is set. */
    agent?: string
    /** mode new: a saved terminal template (name or id) instead of `agent`. */
    template?: string
    /** mode new: folder the session opens in. */
    cwd?: string
    /** mode attach: the Loop project whose session receives the prompt. */
    loopProjectId?: string
    /** mode bot: the bot to wake (its home folder's name). */
    bot?: string
    /**
     * mode bot: `tidy` wakes the bot with BOT_TIDY_PROMPT (src/shared/botMemoryTidy.ts) instead of `prompt` — it writes
     * a tidy-up draft of its MEMORY.md and the app checks and writes it. Absent: the prompt.
     */
    task?: CronBotTask
    /** `prompt` is empty for a tidy job. */
    prompt: string
    missed: CronMissed
    createdAt: number
    updatedAt: number
    /** Who made it: 'app' from the window, or the Control API client name — such a job runs only while the API is on. */
    createdBy: string
    /** Why Autocron switched it off itself (a tidy job that failed BOT_TIDY_FAILURE_LIMIT times in a row); cleared when it is switched on. */
    stoppedReason?: string
    /** Runs before this time do not count toward the failures that switch a tidy job off — set when it is switched on. */
    failuresCountFrom?: number
}

export type CronBotTask = 'tidy'

/**
 * - started: the session was opened / the loop received the prompt
 * - failed:  it could not start (note says why)
 * - missed:  its time passed while nothing could run it, and the policy said not to run (note: skip / notify / expired)
 */
export type CronRunStatus = 'started' | 'failed' | 'missed'

export interface CronRun {
    id: string
    cronId: string
    /** The scheduled minute this run belongs to (ms). Manual runs use the click time. */
    plannedAt: number
    /** When CLI Manager acted on it. */
    at: number
    trigger: 'scheduled' | 'caught-up' | 'manual'
    status: CronRunStatus
    /** Older scheduled times folded into this one (the Mac was off / asleep / the app closed). */
    missedCount: number
    /** The CLI Manager session it opened or typed into — «Open session». */
    sessionId?: string
    note?: string
    /**
     * A «new» run's background session was closed once its work was done (idle CRON_IDLE_CLOSE_MS,
     * no question on screen, nobody opened it). «Open session» then resumes `conversation` in a new session.
     */
    closedAt?: number
    /** The agent conversation the closed session held — copied at closing, before the session is gone. */
    conversation?: CronRunConversation
}

/** Enough to resume a closed run's conversation: the agent, its id and the person's start command. */
export interface CronRunConversation {
    agent: 'claude' | 'codex'
    id: string
    /** The session's own start command (`cldy`, not `claude`), as TerminalSession.cliCommand keeps it. */
    command?: string
    cwd: string
    name: string
}

/** One job as the window and the API show it. */
export interface CronView extends CronJob {
    nextRunAt: number | null
    lastRun: CronRun | null
    /** Why the schedule cannot run, when it cannot (bad expression, missing loop project, Control API off). */
    problem?: string
    /** Made over the Control API while the API is off: it waits until the API is on again. */
    apiOff?: boolean
}

export interface CronState {
    crons: CronView[]
    /** Newest first, all jobs. */
    runs: CronRun[]
}

/** Fields a person or a client sends to make or edit a job. Absent = unchanged (edit) / default (create). */
export interface CronInput {
    name?: unknown
    schedule?: unknown
    mode?: unknown
    agent?: unknown
    template?: unknown
    cwd?: unknown
    loopProjectId?: unknown
    bot?: unknown
    /** `"tidy"`, or null / `"prompt"` for the prompt. */
    task?: unknown
    prompt?: unknown
    missed?: unknown
    enabled?: unknown
}

/**
 * «Go to session» from the Loop tab's Autocron Chat, after a command only a terminal can show
 * (`/config`, a bare `/model`): the main window switches that session to its terminal, and shows the
 * «Back to Chat» bar naming the command (the same as the main window's own Chat does).
 */
export interface CronOpenTerminal {
    command?: string
}

export const CRON_CHANNELS = {
    list: 'cron-list',
    create: 'cron-create',
    update: 'cron-update-job',
    remove: 'cron-remove',
    run: 'cron-run',
    openSession: 'cron-open-session',
    update_broadcast: 'cron-state'
} as const
