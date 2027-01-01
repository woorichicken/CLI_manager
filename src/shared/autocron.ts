import type { MissedPolicy } from './cron'
import { AGENT_CLIS } from './gettingStarted'
import type { IPCResult } from './types'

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
    /** What the job does, in one line. Absent: the screens show the start of its prompt (`CronView.about`). */
    summary?: string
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
     * modes new and attach: the bot this job belongs to — its bot screen lists the job. A label only: the bot is not
     * woken, and the job runs the same without it. A `bot` job belongs to the bot it wakes (`botOfCron`).
     */
    ownerBot?: string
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

/** `GET /v1/health` lists it when this app keeps a job's `ownerBot`: an app without it drops the field and says nothing. */
export const CRON_OWNER_BOT_FEATURE = 'cron-owner-bot'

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
    /** TerminalSession.claudeConfigDir */
    claudeConfigDir?: string
    cwd: string
    name: string
}

/** One job as the window and the API show it. */
export interface CronView extends CronJob {
    nextRunAt: number | null
    lastRun: CronRun | null
    /** The line the screens show: `summary`, else the first sentence of the prompt with secrets masked. Absent for a script without one. */
    about?: string
    /** Why the schedule cannot run, when it cannot (bad expression, missing loop project, Control API off). */
    problem?: string
    /** Made over the Control API while the API is off: it waits until the API is on again. */
    apiOff?: boolean
    /** `ownerBot` names no bot on this Mac (removed or renamed). Said, not a problem: the job runs all the same. */
    ownerBotMissing?: boolean
}

export interface CronState {
    crons: CronView[]
    /** Newest first, all jobs. */
    runs: CronRun[]
}

const CRON_PARTS: ReadonlyArray<[string, (job: CronJob) => unknown[]]> = [
    ['name', (job) => [job.name]],
    ['summary', (job) => [job.summary]],
    ['schedule', (job) => [job.schedule]],
    ['prompt', (job) => [job.prompt]],
    ['«paused»', (job) => [job.enabled]],
    ['what it runs', (job) => [job.mode, job.agent, job.template, job.cwd, job.loopProjectId, job.bot, job.task]],
    ['«if missed»', (job) => [job.missed.policy, job.missed.withinMinutes]],
    ['«belongs to»', (job) => [job.ownerBot]]
]

function changedCronParts(before: CronJob, now: CronJob): string[] {
    return CRON_PARTS.filter(([, of]) => JSON.stringify(of(before)) !== JSON.stringify(of(now))).map(([name]) => name)
}

/** What another person changed of a job while it was edited here, in words. */
export function changedCronWords(before: CronJob, now: CronJob): string {
    const changed = changedCronParts(before, now)
    return changed.length ? `its ${changed.join(', ')} ${changed.length === 1 ? 'was' : 'were'} changed` : 'it was changed'
}

/**
 * Whether the job as it would be `saved` loses something that was changed since it was `seen`. Judged by the result: a save
 * also takes away what it does not send (a job made to wake a bot belongs to no other), and keeps what it does not touch.
 */
export function putsOverAChange(seen: CronJob, now: CronJob, saved: CronJob): boolean {
    const lost = changedCronParts(now, saved)
    return changedCronParts(seen, now).some((part) => lost.includes(part))
}

/** `changed`: nothing was saved, and this is the job as someone else has made it since. */
export type CronSaveResult = IPCResult<CronView> & { changed?: CronView }

/** The bot whose screen lists the job: the one it wakes, else the one it was put under. */
export function botOfCron(job: Pick<CronJob, 'mode' | 'bot' | 'ownerBot'>): string | undefined {
    return job.mode === 'bot' ? job.bot : job.ownerBot
}

const SCRIPT_RUNNERS = new Set(['node', 'bun', 'deno', 'npx', 'pnpm', 'npm', 'yarn', 'sh', 'bash', 'zsh', 'python', 'python3', 'uv', 'ruby', 'perl', 'osascript', 'make'])

export type CronRunsKind = 'bot' | 'loop' | 'script' | 'session'

/** What a job starts, for a row that has no room for the whole command: folders are left off its paths. */
export function cronRuns(job: Pick<CronJob, 'mode' | 'agent' | 'template'>): { kind: CronRunsKind; words: string } {
    if (job.mode === 'bot') return { kind: 'bot', words: '' }
    if (job.mode === 'attach') return { kind: 'loop', words: 'types into a loop' }
    if (job.template) return { kind: 'session', words: `template "${job.template}"` }
    const command = job.agent?.trim() ?? ''
    const words = command.replace(/(^|\s)[~.\w@-]*\/(?:[^\s/]+\/)*(?=[^\s/])/g, '$1')
    const first = command.split(/\s/)[0]
    const program = first.slice(first.lastIndexOf('/') + 1)
    const agent = (AGENT_CLIS as readonly string[]).includes(program)
    return { kind: !agent && (first.includes('/') || SCRIPT_RUNNERS.has(program)) ? 'script' : 'session', words }
}

/** Fields a person or a client sends to make or edit a job. Absent = unchanged (edit) / default (create). */
export interface CronInput {
    name?: unknown
    /** One line, or null / '' for none. */
    summary?: unknown
    /** Control API, on an edit: `summary` as it was read, null for none. Another one there by now refuses the edit, which `rev` does not. */
    summarySeen?: unknown
    schedule?: unknown
    mode?: unknown
    agent?: unknown
    template?: unknown
    cwd?: unknown
    loopProjectId?: unknown
    bot?: unknown
    /** A bot's name, or null / '' for none. */
    ownerBot?: unknown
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
