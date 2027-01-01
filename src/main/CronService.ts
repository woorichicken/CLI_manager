import { isAbsolute } from 'path'
import { CronInput, CronJob, CronOpenTerminal, CronRun, CronRunConversation, CronState, CronView, putsOverAChange } from '../shared/autocron'
import type { LoopState } from '../shared/types'
import type { ConversationTurn } from '../shared/conversation'
import { cutText } from '../shared/cutText'
import { maskSecretLines } from './maskSecrets'
import { CODEX_ERROR_SOURCE } from './transcript/codexTranscript'
import { nextRun, parseCron, planTick } from '../shared/cron'
import { ControlApiError } from './ControlApiService'
import { AGENT_STARTING_CODE } from './remoteResume'
import { Checked, CronStore } from './CronStore'
import type { BotWakeResult } from '../shared/bots'
import {
    BOT_TIDY_DRAFT_BAD_SETTLE_MS,
    BOT_TIDY_DRAFT_FILE,
    BOT_TIDY_DRAFT_POLL_MS,
    BOT_TIDY_DRAFT_SETTLE_MS,
    BOT_TIDY_DRAFT_WAIT_MS,
    BOT_TIDY_FAILURE_LIMIT,
    BOT_TIDY_PROMPT,
    sameDraftPrint,
    type BotTidyDraftPrint
} from '../shared/botMemoryTidy'
import type { BotTidyResult } from './botMemory'

/** How often the scheduler looks. A run is «on time» within ON_TIME_GRACE_MS (2 min) of its minute. */
export const CRON_TICK_MS = 30_000
/** Who made a job in the Loop tab. Any other `createdBy` is a Control API client. */
export const CRON_MADE_IN_WINDOW = 'app'
const DISCARDED_NOTE = 'Nothing had happened in the session, so it was closed.'
const API_OFF_NOTE = 'the Control API is off — this job was made over the API, so it runs only while the API is on (Settings)'

/**
 * What typing a prompt into a loop came to (ControlApiService.typeIntoLoop):
 * - submitted: the prompt left the input box (or the program draws none)
 * - busy:      the input box already held text — a person's draft — so nothing was typed
 * - used:      someone used the terminal as the prompt was about to be typed — nothing was typed
 * - asking:    a question or menu is on screen — nothing was typed
 * - asked:     the prompt was typed, then a question came up: Enter was not pressed
 * - stuck:     the prompt was still in the box after Enter and the retries
 * - gone:      the terminal is no longer running, or another one took its place — nothing was typed
 * - lost:      the terminal took no more after the prompt was typed (it ended, was replaced or refused a key): whether the prompt went in is not known
 * - released:  the loop was released, removed or restarted on the same terminal
 * - ended:     the agent ended and a shell reads what is typed — nothing was typed
 * - behind:    the app's copy of the screen does not follow the terminal — nothing was typed
 * - unknown:   the prompt was typed, then its Enter was withheld or the copy stopped following: whether it went in is not known
 */
export type LoopTypeResult = 'submitted' | 'busy' | 'used' | 'asking' | 'asked' | 'stuck' | 'gone' | 'lost' | 'released' | 'ended' | 'behind' | 'unknown'

/** What became of a prompt that was not seen to go in: «lost» and «released» may have, so nobody is told to send it again unlooked. */
export const LOOP_TYPE_NOTES: Record<Exclude<LoopTypeResult, 'submitted'>, string> = {
    busy: 'the loop\'s input line already has text someone was typing — nothing was typed, so the two do not mix',
    used: 'someone used the loop\'s terminal as the prompt was about to be typed, so nothing was typed',
    asking: 'the loop is showing a question or menu, so the prompt was not typed — answer it in the Loop tab',
    asked: 'a question came up in the loop while the prompt was typed, so it was not sent — answer it in the Loop tab, then look at the input line there',
    stuck: 'the prompt is still in the input box of the loop — send it in the Loop tab',
    gone: 'the loop terminal is gone',
    lost: 'the loop terminal took nothing more after the prompt was typed — it may already have gone in, so check the loop before sending it again',
    released: 'the loop was released, removed or restarted before submission was confirmed — check the terminal before sending again',
    ended: 'the agent in the loop has exited — only the shell is left, so the prompt was not typed',
    behind: 'the app\'s copy of the loop\'s screen has not caught up with the terminal, so the prompt was not typed — look at it in the Loop tab',
    unknown: 'the prompt was typed, but whether it went in could not be confirmed — look at the loop before sending it again'
}

/**
 * A «new» run's session sits out of the session lists while it works (TerminalSession.hidden). Once it has
 * been idle this long — no output, nothing running, no question on the screen — it is closed and its
 * conversation kept on the run, so «Open session» resumes it; one that cannot be closed (see `close`) is
 * shown instead. Ten minutes leaves room for a person who glances at the Loop tab's Chat after the run,
 * without keeping finished agents around for hours.
 */
export const CRON_IDLE_CLOSE_MS = 10 * 60_000

function turnFailure(turns?: ConversationTurn[]): string | undefined {
    const part = turns?.flatMap(turn => turn.parts).findLast(part =>
        part.kind !== 'compact' && part.kind !== 'hook' && part.kind !== 'task_result' && (part.kind !== 'notice' || part.source === CODEX_ERROR_SOURCE)
    )
    if (part?.kind === 'notice' || (part?.kind === 'text' && part.error)) {
        const line = part.text.replace(/\s+/g, ' ').trim()
        return cutText(maskSecretLines([line]).lines[0], 200) || 'The last turn failed.'
    }
}

/** What a background session is doing, read from the screen mirror. */
export type CronBackgroundState =
    | { kind: 'gone' }
    | { kind: 'working' }
    | { kind: 'question'; question: string }
    /** `since`: the last output (or the exit) — the clock the idle close counts from. */
    | { kind: 'idle'; since: number }

/** The parts of the app a background «new» run needs. Absent: runs open ordinary sessions (the unit tests). */
export interface CronBackgroundDeps {
    /** Sessions carrying the hidden flag now. */
    hiddenSessionIds(): string[]
    state(sessionId: string): CronBackgroundState
    /** Subagents still run after its turn, which its screen can show as rest. */
    agentsRun?(sessionId: string): Promise<boolean>
    hasDelegatedWork?(sessionId: string): boolean | Promise<boolean>
    /** False: only its shell is in front, so no completion notice can reach it. True when that cannot be told. Reads the process list. */
    agentStillThere?(sessionId: string): Promise<boolean>
    recentTurns?(sessionId: string): Promise<ConversationTurn[]>
    /** Clears the hidden flag: the session joins the lists, and is never closed by Autocron again. */
    reveal(sessionId: string): void
    /**
     * Closes the session and returns its conversation — only when one can be resumed (a Claude or Codex
     * conversation id) and its input box holds no unsent draft. Otherwise null, and nothing is closed:
     * closing would lose the scrollback, or the draft, for good.
     */
    close(sessionId: string): CronRunConversation | null
    /** Closes a session its prompt never reached, only when nothing at all happened in it. False: kept. */
    discard(sessionId: string): Promise<boolean>
    /** Opens a new session that resumes the conversation, shown in the main window. Its id. */
    resume(conversation: CronRunConversation, quiet?: boolean): Promise<string>
    /** The session stopped on a question: the person is asked once, in the app's inbox. */
    askPerson(sessionId: string, text: string): void
}

/** Where a tidy run's bot is since it was woken: a new draft file, applied or refused another way, or nothing yet. */
export type TidyRunState = 'pending' | { draft: BotTidyDraftPrint } | { applied: number } | { refused: { code: string; message: string } }

/** Why a tidy run stopped waiting for its draft before applying one. */
type TidyCancel = 'stopped' | 'changed' | 'removed'

const TIDY_CANCEL_NOTES: Record<Exclude<TidyCancel, 'removed'>, string> = {
    stopped: 'stopped waiting for the draft — Autocron stopped (the app quit); nothing was applied',
    changed: 'stopped waiting for the draft — the job was changed; nothing was applied'
}

/** A tidy run waiting for its draft: cancelled when Autocron stops or its job is changed or removed. */
interface TidyWait {
    jobId: string
    /** The job's generation when the run started (CronService.generations). */
    generation: number
    cancelled: TidyCancel | null
    /** Ends the current pause between looks at once. */
    wake: () => void
}

/** A tidy run's start: the job's generation, and the draft file there before the wake (runBot fills it). */
interface TidyStart {
    generation: number
    before: BotTidyDraftPrint | null
}

export interface OpenedSession {
    sessionId: string
    terminalStarted: boolean
    promptSent: boolean
    note?: string
}

export interface CronRunExpectation {
    updatedAt: number
    bot: string
    lastRunId: string
    sessionId: string
    controlledBy: string
    connectedAt: string
}

export class CronChangedError extends Error {
    constructor(readonly delivery: 'pending' | 'refused' | 'typed' = 'pending') {
        super({
            pending: 'The job, last run, controlled lead session or the program in front of it changed or could not be confirmed.',
            refused: 'The terminal refused the prompt. No Enter was sent.',
            typed: 'The prompt was left in the input box and was not submitted. Clear it and check the job and session again.'
        }[delivery])
    }

    get typed(): boolean {
        return this.delivery === 'typed'
    }
}

export interface CronServiceDeps {
    store: CronStore
    hasFolder?(path: string): boolean
    /** Opens a session the way the Control API does (ControlApiService.openSession). */
    openSession(input: { path: string; template?: string; command?: string; name: string; prompt: string; hidden?: boolean }): Promise<OpenedSession>
    loops(): LoopState
    /**
     * Types one line into a loop terminal and presses Enter the Control API's way: refused while the
     * input box holds a person's draft, Enter pressed again while the prompt stays in the box.
     */
    typeIntoLoop(terminalId: string, text: string, pty: unknown, generation?: number): Promise<LoopTypeResult>
    loopGeneration?(terminalId: string): number
    hasTerminal(terminalId: string): boolean
    /** Which terminal is there now (TerminalManager.attachedPty): a prompt that waits its turn is for that one. */
    attachedPty(terminalId: string): unknown
    /**
     * Whether a prompt may be typed into the loop now — null when it may, else why not: only the
     * shell is left (the agent exited), or the screen shows a question where Enter would pick the
     * highlighted option (the Control API's input guard, CLAUDE.md «Control API» 3).
     */
    loopRefusal(terminalId: string): Promise<string | null>
    /** Makes sure the main window exists (hidden is fine) so a new session's terminal can start — it is spawned by the window. */
    ensureMainWindow(): Promise<void>
    /**
     * Whether the Control API is switched on. A job a client made over the API runs only while it
     * is (decision 0006 addendum): turning the API off is how a person ends every API reach,
     * and a job's `agent` is a command typed into a shell.
     */
    apiOn(): boolean
    /** A system notification for «notify» misses and failures. */
    notify(title: string, body: string): void
    /** Focus a session in the main window — «Open session». False when it is gone.
     *  With `terminal`, the main window also switches that session to its terminal. */
    focusSession(sessionId: string, terminal?: CronOpenTerminal): boolean
    /** Background sessions for «new» runs: opened hidden, closed when done, resumed on «Open session». */
    background?: CronBackgroundDeps
    /** «bot» jobs: BotService.wake (its refusals are thrown), and whether the bot's home is there. Absent: bot jobs fail. */
    bots?: {
        wake(name: string, prompt: string): Promise<BotWakeResult>
        exists(name: string): boolean
        /** `exists` for a whole list of jobs, the bots' folder read from the settings once. Absent: `exists` for each. */
        lookup?(): (name: string) => boolean
        /** A tidy task (BotService): the draft file before the wake, where the tidy-up stands since, applying the draft. */
        tidy?: {
            print(name: string): BotTidyDraftPrint | null
            /** What to type: BOT_TIDY_PROMPT with this run's limit and the last refusal (botTidyPrompt). Absent: BOT_TIDY_PROMPT. */
            prompt?(name: string): string
            state(name: string, since: number, before: BotTidyDraftPrint | null): TidyRunState
            /** Applies exactly the draft file `expect` describes; `proceed` false (asked under the lock) is 409 cancelled. */
            apply(name: string, input: { expect: BotTidyDraftPrint; proceed: () => boolean }): Promise<BotTidyResult>
        }
    }
    /** Tests only (CLIMANGER_TEST_USERDATA): a shorter tick and idle close, so an app test can watch one. */
    timing?: { tickMs?: number; idleCloseMs?: number; tidyWaitMs?: number; tidyPollMs?: number; tidySettleMs?: number; tidyBadSettleMs?: number }
    now?: () => number
}

/**
 * Autocron: the scheduler (a 30-second tick plus a tick on wake) and the runner.
 *
 * Each tick asks shared/cron `planTick` what each job owes since its bookmark; that folds
 * whatever was missed while the Mac was off, asleep or the app closed into one decision,
 * following the job's «missed» setting. The bookmark moves before the run starts, so a crash
 * mid-run never replays it.
 */
export class CronService {
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly inFlight = new Set<string>()
    /** Typing into one loop terminal, one job at a time: text, pause, Enter must not interleave. */
    private readonly terminalQueue = new Map<string, Promise<unknown>>()
    private ticking: Promise<void> | null = null
    /** «Waiting for you» already sent for this session and question — the inbox is asked once per question. */
    private readonly asked = new Map<string, string>()
    /** «Resume» on a closed run while its new session is still starting — a second click joins it, no second session. */
    private readonly resuming = new Map<string, Promise<string>>()
    /** «new» runs between opening their session and recording the run: their hidden session has no record yet. */
    private startingNew = 0
    /** Tidy runs waiting for their draft. */
    private readonly tidyWaits = new Set<TidyWait>()
    /** Bumped when a job is changed or removed: a tidy run started before applies nothing. */
    private readonly generations = new Map<string, number>()

    constructor(private readonly deps: CronServiceDeps) {}

    private now(): number {
        return this.deps.now ? this.deps.now() : Date.now()
    }

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), this.deps.timing?.tickMs ?? CRON_TICK_MS)
        void this.tick()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        this.cancelTidyWaits('stopped')
    }

    private generation(jobId: string): number {
        return this.generations.get(jobId) ?? 0
    }

    private cancelTidyWaits(reason: TidyCancel, jobId?: string): void {
        if (jobId !== undefined) this.generations.set(jobId, this.generation(jobId) + 1)
        for (const wait of this.tidyWaits) {
            if (jobId !== undefined && wait.jobId !== jobId) continue
            wait.cancelled ??= reason
            wait.wake()
        }
    }

    /** Whether a waiting tidy run may still apply: not cancelled, its job there and unchanged since it started. */
    private tidyWanted(wait: TidyWait): boolean {
        if (wait.cancelled) return false
        if (!this.deps.store.get(wait.jobId)) wait.cancelled = 'removed'
        else if (this.generation(wait.jobId) !== wait.generation) wait.cancelled = 'changed'
        return wait.cancelled === null
    }

    private pause(ms: number, wait: TidyWait): Promise<void> {
        return new Promise((resolve) => {
            const done = (): void => {
                clearTimeout(timer)
                wait.wake = () => {}
                resolve()
            }
            const timer = setTimeout(done, ms)
            wait.wake = done
        })
    }

    /** One pass over every job. Overlapping calls (timer + wake) share the same pass. */
    tick(): Promise<void> {
        if (this.ticking) return this.ticking
        this.ticking = this.runTick().finally(() => {
            this.ticking = null
        })
        return this.ticking
    }

    private async runTick(): Promise<void> {
        const now = this.now()
        const work: Promise<unknown>[] = [this.sweepBackground(now)]
        for (const job of this.deps.store.list()) {
            if (!job.enabled) continue
            const parsed = parseCron(job.schedule)
            if (!parsed.ok) continue
            if (this.waitsForApi(job)) {
                // like a paused job: the bookmark moves, so turning the API back on starts from then
                this.deps.store.setCheckedAt(job.id, now)
                continue
            }
            const actions = planTick(parsed.schedule, this.deps.store.checkedAt(job), now, job.missed)
            this.deps.store.setCheckedAt(job.id, now)
            for (const action of actions) {
                if (action.type === 'run') {
                    work.push(this.run(job, { plannedAt: action.plannedAt, trigger: action.reason, missedCount: action.missedCount }))
                } else {
                    const note = action.why === 'skip'
                        ? 'missed — set to skip'
                        : action.why === 'notify'
                            ? 'missed — set to notify only'
                            : `missed — more than ${job.missed.withinMinutes} min late`
                    this.deps.store.addRun({
                        cronId: job.id, plannedAt: action.plannedAt, at: now, trigger: 'scheduled',
                        status: 'missed', missedCount: action.missedCount, note
                    })
                    if (action.why !== 'skip') {
                        this.deps.notify(`Autocron missed: ${job.name}`, `${new Date(action.plannedAt).toLocaleString()} — ${note}`)
                    }
                }
            }
        }
        await Promise.all(work)
    }

    /** «Run now» from the window or `POST /v1/crons/:id/run`. */
    runNow(ref: string): Promise<CronRun> {
        const job = this.deps.store.get(ref)
        if (!job) return Promise.reject(new Error('no such job'))
        const now = this.now()
        return this.run(job, { plannedAt: now, trigger: 'manual', missedCount: 0 })
    }

    async runExpected(
        id: string,
        expected: CronRunExpectation,
        send: (prompt: string, checkJob: () => void) => Promise<boolean>
    ): Promise<CronRun | undefined> {
        const job = this.deps.store.get(id)
        if (job?.id !== id) return undefined
        const checkJob = (current = this.deps.store.get(id)): void => {
            const last = this.deps.store.lastRun(id)
            if (!this.deps.apiOn() || current?.id !== id || current.enabled !== true || current.mode !== 'bot' || current.task !== undefined ||
                current.bot !== expected.bot || current.updatedAt !== expected.updatedAt || last?.id !== expected.lastRunId ||
                last.status !== 'started' || last.sessionId !== expected.sessionId || last.closedAt !== undefined) {
                throw new CronChangedError()
            }
        }
        if (this.inFlight.has(id)) throw new CronChangedError()
        checkJob(job)
        const base = { cronId: id, plannedAt: this.now(), trigger: 'manual' as const, missedCount: 0, sessionId: expected.sessionId }
        this.inFlight.add(id)
        try {
            const submitted = await send(job.prompt, checkJob)
            const run = this.deps.store.addRun({
                ...base, at: this.now(), status: submitted ? 'started' : 'failed',
                note: submitted ? 'typed into its session' : 'The prompt is in the input box but was not submitted. Look there: answer a question first if one is open, then press Enter.'
            })
            if (!submitted) this.deps.notify(`Autocron failed: ${job.name}`, run.note ?? '')
            return run
        } catch (error) {
            if (error instanceof CronChangedError && error.delivery !== 'pending') {
                this.deps.store.addRun({ ...base, at: this.now(), status: 'failed', note: error.message })
                this.deps.notify(`Autocron failed: ${job.name}`, error.message)
            }
            throw error
        } finally {
            this.inFlight.delete(id)
        }
    }

    /** A job made over the Control API, while the API is off. */
    private waitsForApi(job: CronJob, apiOn = this.deps.apiOn): boolean {
        return job.createdBy !== CRON_MADE_IN_WINDOW && !apiOn()
    }

    private async run(job: CronJob, at: { plannedAt: number; trigger: CronRun['trigger']; missedCount: number }): Promise<CronRun> {
        const base = { cronId: job.id, plannedAt: at.plannedAt, trigger: at.trigger, missedCount: at.missedCount }
        if (this.waitsForApi(job)) return this.deps.store.addRun({ ...base, at: this.now(), status: 'failed', note: API_OFF_NOTE })
        if (this.inFlight.has(job.id)) {
            return this.deps.store.addRun({ ...base, at: this.now(), status: 'failed', note: 'the previous run was still starting' })
        }
        this.inFlight.add(job.id)
        if (job.mode === 'new') this.startingNew++
        let waitingForTidy = false
        try {
            const since = this.now()
            const tidyStart: TidyStart = { generation: this.generation(job.id), before: null }
            const result = job.mode === 'attach' ? await this.runAttach(job) : job.mode === 'bot' ? await this.runBot(job, tidyStart) : await this.runNew(job)
            const run = this.deps.store.addRun({ ...base, at: this.now(), ...result })
            if (run.status === 'started' && job.mode === 'bot' && job.task === 'tidy') {
                waitingForTidy = true
                void this.awaitTidy(job, run, since, tidyStart)
            }
            if (run.status === 'failed') {
                this.deps.notify(`Autocron failed: ${job.name}`, run.note ?? '')
                this.stopAfterFailures(job)
                // a session that did not get its prompt needs a person (a trust question, a slow start):
                // it must not sit out of the lists waiting for someone who cannot see it
                if (job.mode === 'new' && run.sessionId) this.deps.background?.reveal(run.sessionId)
            }
            return run
        } catch (error) {
            const note = error instanceof Error ? error.message : String(error)
            this.deps.notify(`Autocron failed: ${job.name}`, note)
            const sessionId = error instanceof ControlApiError ? error.details?.sessionId : undefined
            const run = this.deps.store.addRun({ ...base, at: this.now(), status: 'failed', note, ...(typeof sessionId === 'string' ? { sessionId } : {}) })
            this.stopAfterFailures(job)
            if (at.trigger === 'manual' && error instanceof ControlApiError && error.code === AGENT_STARTING_CODE) throw error
            return run
        } finally {
            if (job.mode === 'new') this.startingNew--
            if (!waitingForTidy) this.inFlight.delete(job.id)
        }
    }

    /**
     * A tidy run after its wake: waits for the bot's draft (BOT_TIDY_DRAFT_WAIT_MS), applies it in the app and records
     * what came of it on the run — tidied, refused with why, or no draft. The job stays in flight meanwhile. Stopping
     * Autocron, or changing or removing the job, ends the wait before anything is applied.
     */
    private async awaitTidy(job: CronJob, run: CronRun, since: number, start: TidyStart): Promise<void> {
        const wait: TidyWait = { jobId: job.id, generation: start.generation, cancelled: null, wake: () => {} }
        this.tidyWaits.add(wait)
        let outcome: Pick<CronRun, 'status' | 'note'> | null
        try {
            outcome = await this.tidyOutcome(job.bot!, since, start.before, wait)
        } catch (error) {
            outcome = { status: 'failed', note: error instanceof Error ? error.message : String(error) }
        } finally {
            this.tidyWaits.delete(wait)
            this.inFlight.delete(job.id)
        }
        if (outcome === null) {
            if (wait.cancelled && wait.cancelled !== 'removed') this.deps.store.updateRun(run.id, { status: 'failed', note: TIDY_CANCEL_NOTES[wait.cancelled] })
            return
        }
        if (!this.deps.store.updateRun(run.id, outcome)) return
        if (outcome.status === 'failed') {
            this.deps.notify(`Autocron failed: ${job.name}`, outcome.note ?? '')
            this.stopAfterFailures(job)
        }
    }

    /**
     * Looks for the draft every BOT_TIDY_DRAFT_POLL_MS. A draft is a draft.json other than the one there before the
     * wake; it is applied once two looks BOT_TIDY_DRAFT_SETTLE_MS apart (BOT_TIDY_DRAFT_BAD_SETTLE_MS while it is not
     * JSON) see the same file, and only that file is applied. Null: the wait was cancelled.
     */
    private async tidyOutcome(bot: string, since: number, before: BotTidyDraftPrint | null, wait: TidyWait): Promise<Pick<CronRun, 'status' | 'note'> | null> {
        const tidy = this.deps.bots?.tidy
        if (!tidy) return { status: 'failed', note: 'tidy-ups are not available in this build' }
        const waitMs = this.deps.timing?.tidyWaitMs ?? BOT_TIDY_DRAFT_WAIT_MS
        const pollMs = this.deps.timing?.tidyPollMs ?? BOT_TIDY_DRAFT_POLL_MS
        const settleMs = this.deps.timing?.tidySettleMs ?? BOT_TIDY_DRAFT_SETTLE_MS
        const badSettleMs = this.deps.timing?.tidyBadSettleMs ?? BOT_TIDY_DRAFT_BAD_SETTLE_MS
        const deadline = this.now() + waitMs
        let seen: { print: BotTidyDraftPrint; at: number } | null = null
        for (;;) {
            if (!this.tidyWanted(wait)) return null
            const state = tidy.state(bot, since, before)
            if (typeof state === 'object' && 'applied' in state) return { status: 'started', note: 'tidied (applied outside the run)' }
            if (typeof state === 'object' && 'refused' in state) return { status: 'failed', note: `draft refused: ${state.refused.code} — ${state.refused.message}` }
            if (typeof state === 'object' && 'draft' in state) {
                const print = state.draft
                if (!seen || !sameDraftPrint(seen.print, print)) seen = { print, at: this.now() }
                else if (this.now() - seen.at >= (print.json ? settleMs : badSettleMs)) {
                    try {
                        const r = await tidy.apply(bot, { expect: print, proceed: () => this.tidyWanted(wait) })
                        return {
                            status: 'started',
                            note: `tidied: ${r.linesBefore} → ${r.linesAfter} lines (kept ${r.kept} · merged ${r.merged.lines} · retired ${r.retired.length} · added ${r.added.length}${r.dated ? ` · dated ${r.dated}` : ''}${r.owned ? ` · to owner ${r.owned}` : ''})`
                        }
                    } catch (error) {
                        const code = (error as { code?: unknown }).code
                        if (code === 'cancelled') return null
                        if (code !== 'draft_changed') {
                            const why = error instanceof Error ? (typeof code === 'string' ? `${code} — ${error.message}` : error.message) : String(error)
                            return { status: 'failed', note: `draft refused: ${why}` }
                        }
                        seen = null
                    }
                }
            } else seen = null
            if (this.now() >= deadline) return { status: 'failed', note: `no draft within ${Math.round(waitMs / 60_000)} min — the bot did not write ${BOT_TIDY_DRAFT_FILE}` }
            await this.pause(pollMs, wait)
        }
    }

    private async runNew(job: CronJob): Promise<Pick<CronRun, 'status' | 'sessionId' | 'note'>> {
        await this.deps.ensureMainWindow()
        const stamp = new Date(this.now())
        const label = `${stamp.getMonth() + 1}/${stamp.getDate()} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`
        const opened = await this.deps.openSession({
            path: job.cwd!,
            ...(job.template ? { template: job.template } : { command: job.agent }),
            name: `${job.name} · ${label}`,
            prompt: job.prompt,
            ...(this.deps.background ? { hidden: true } : {})
        })
        if (!opened.terminalStarted) {
            return { status: 'failed', sessionId: opened.sessionId, note: opened.note ?? 'the terminal did not start' }
        }
        if (!opened.promptSent) {
            const note = opened.note ?? 'the prompt was not sent'
            // one more empty session a run otherwise: a job that cannot start fails the same way every time
            if (await this.deps.background?.discard(opened.sessionId)) return { status: 'failed', note: `${note} ${DISCARDED_NOTE}` }
            return { status: 'failed', sessionId: opened.sessionId, note }
        }
        return { status: 'started', sessionId: opened.sessionId, ...(opened.note ? { note: opened.note } : {}) }
    }

    private async runBot(job: CronJob, tidyStart: TidyStart): Promise<Pick<CronRun, 'status' | 'sessionId' | 'note'>> {
        const bots = this.deps.bots
        if (!bots) return { status: 'failed', note: 'bots are not available in this build' }
        if (!job.bot || !bots.exists(job.bot)) return { status: 'failed', note: `there is no bot "${job.bot ?? ''}"` }
        if (job.task === 'tidy') {
            if (!bots.tidy) return { status: 'failed', note: 'tidy-ups are not available in this build' }
            tidyStart.before = bots.tidy.print(job.bot)
        }
        const prompt = job.task === 'tidy' ? (bots.tidy?.prompt?.(job.bot) ?? BOT_TIDY_PROMPT) : job.prompt
        const woke = await bots.wake(job.bot, prompt)
        if (!woke.promptSent) return { status: 'failed', sessionId: woke.sessionId, note: woke.note ?? 'the prompt was not sent' }
        const how = woke.status === 'typed' ? 'typed into its session' : woke.status === 'resumed' ? 'resumed its last conversation' : 'opened a session'
        const said = woke.note ? `${how} — ${woke.note}` : how
        return { status: 'started', sessionId: woke.sessionId, note: job.task === 'tidy' ? `${said} — waiting for its draft` : said }
    }

    /** A tidy job whose last BOT_TIDY_FAILURE_LIMIT runs all failed is switched off, with why (Orca's tidy-up does the same). */
    private stopAfterFailures(job: CronJob): void {
        const current = this.deps.store.get(job.id)
        if (!current?.enabled || current.task !== 'tidy') return
        const countFrom = current.failuresCountFrom ?? 0
        const recent = this.deps.store.runs(job.id).filter((run) => run.status !== 'missed' && run.at >= countFrom).slice(0, BOT_TIDY_FAILURE_LIMIT)
        if (recent.length < BOT_TIDY_FAILURE_LIMIT || recent.some((run) => run.status !== 'failed')) return
        const reason = `switched off after ${BOT_TIDY_FAILURE_LIMIT} failed runs in a row — last: ${recent[0].note ?? 'failed'}`
        if (this.deps.store.stop(job.id, reason, this.now())) this.deps.notify(`Autocron switched off: ${job.name}`, reason)
    }

    private async runAttach(job: CronJob): Promise<Pick<CronRun, 'status' | 'sessionId' | 'note'>> {
        const state = this.deps.loops()
        const project = state.projects.find((p) => p.id === job.loopProjectId)
        if (!project) return { status: 'failed', note: 'the Loop project was removed' }
        const session = state.sessions.find((s) => s.loopProjectId === project.id)
        if (!session || !this.deps.hasTerminal(session.terminalId)) {
            return { status: 'failed', note: `the loop in "${project.name}" is not running — open it in the Loop tab` }
        }
        const terminalId = session.terminalId
        const pty = this.deps.attachedPty(terminalId)
        const generation = this.deps.loopGeneration?.(terminalId)
        return this.oneAtATime<Pick<CronRun, 'status' | 'sessionId' | 'note'>>(terminalId, async () => {
            // asked inside the queue: the job before this one may have just opened a question
            const refusal = await this.deps.loopRefusal(terminalId)
            if (refusal) return { status: 'failed', sessionId: terminalId, note: refusal }
            const result = await this.deps.typeIntoLoop(terminalId, job.prompt.replace(/\r?\n/g, ' '), pty, generation)
            if (result === 'submitted') return { status: 'started', sessionId: terminalId }
            return { status: 'failed', ...(result === 'gone' || result === 'lost' ? {} : { sessionId: terminalId }), note: LOOP_TYPE_NOTES[result] }
        })
    }

    /**
     * Background sessions, each tick: a hidden session whose run is done is closed (its conversation kept
     * for «Open session»); one stopped on a question asks the person in the inbox and stays; one no live
     * run points at any more (its job deleted, its record cut at CRON_RUNS_MAX, a failed start) is shown,
     * so no session is ever left where nobody can see it. Reads the screen mirror only for hidden sessions.
     */
    private async sweepBackground(now: number): Promise<void> {
        const background = this.deps.background
        if (!background) return
        let hidden = new Set(background.hiddenSessionIds())
        for (const id of this.asked.keys()) if (!hidden.has(id)) this.asked.delete(id)
        if (hidden.size === 0) return
        let owned = this.ownedRuns(hidden)
        const ownedAtStart = owned
        let waited = false
        for (const sessionId of [...hidden]) {
            if (waited) {
                // meanwhile a run may have finished starting, a session been opened or closed, a job removed
                hidden = new Set(background.hiddenSessionIds())
                owned = this.ownedRuns(hidden)
                waited = false
            }
            if (!hidden.has(sessionId)) continue
            const entry = owned.get(sessionId)
            if (!entry) {
                // a run still starting has opened its session but not recorded it: not an orphan yet
                if (this.startingNew === 0) background.reveal(sessionId)
                continue
            }
            const state = background.state(sessionId)
            if (state.kind !== 'question') this.asked.delete(sessionId)
            if (state.kind === 'question') {
                if (this.asked.get(sessionId) !== state.question) {
                    this.asked.set(sessionId, state.question)
                    background.askPerson(sessionId, `Autocron "${entry.job.name}" is waiting for you: ${state.question}`.slice(0, 200))
                }
                continue
            }
            // since 0: no output yet (a restored session whose terminal has not drawn) — not idle, just not started
            if (state.kind !== 'idle' || state.since <= 0) continue
            if (now - state.since < (this.deps.timing?.idleCloseMs ?? CRON_IDLE_CLOSE_MS)) continue
            const newerRunHiddenAllAlong = (): boolean => {
                for (const [id, { run, job }] of this.ownedRuns(new Set(background.hiddenSessionIds()))) {
                    if (run.id === entry.run.id) return false
                    if (job.id === entry.job.id && ownedAtStart.get(id)?.run.id === run.id) return true
                }
                return false
            }
            waited = true
            if (await background.agentsRun?.(sessionId)) continue
            const asked = !newerRunHiddenAllAlong()
            if (asked && await background.hasDelegatedWork?.(sessionId)
                && (await background.agentStillThere?.(sessionId).catch(() => true)) !== false) continue
            const turns = await background.recentTurns?.(sessionId).catch(() => undefined)
            const current = background.state(sessionId)
            if (current.kind !== 'idle' || current.since !== state.since || !background.hiddenSessionIds().includes(sessionId)) continue
            if (!asked && !newerRunHiddenAllAlong()) continue
            if (this.deps.store.get(entry.job.id)?.mode !== 'new') continue
            if (!this.deps.store.runs(entry.job.id).some(r => r.id === entry.run.id && r.sessionId === sessionId && r.closedAt === undefined)) continue
            const note = turnFailure(turns)
            const conversation = background.close(sessionId)
            if (conversation) this.deps.store.updateRun(entry.run.id, {
                closedAt: now, conversation, ...(note ? { status: 'failed', note } : {})
            })
            // nothing to resume it from (no conversation id yet, another program), or an unsent draft: show it rather than lose it
            else background.reveal(sessionId)
        }
    }

    /** The live «new» run each hidden session belongs to, newest first. */
    private ownedRuns(hidden: ReadonlySet<string>): Map<string, { run: CronRun; job: CronJob }> {
        const owned = new Map<string, { run: CronRun; job: CronJob }>()
        for (const run of this.deps.store.runs()) {
            if (!run.sessionId || !hidden.has(run.sessionId) || owned.has(run.sessionId)) continue
            const job = this.deps.store.get(run.cronId)
            if (run.status === 'started' && run.closedAt === undefined && job?.mode === 'new') owned.set(run.sessionId, { run, job })
        }
        return owned
    }

    private oneAtATime<T>(terminalId: string, work: () => Promise<T>): Promise<T> {
        const previous = this.terminalQueue.get(terminalId) ?? Promise.resolve()
        const next = previous.catch(() => undefined).then(work)
        this.terminalQueue.set(terminalId, next)
        void next.finally(() => {
            if (this.terminalQueue.get(terminalId) === next) this.terminalQueue.delete(terminalId)
        }).catch(() => undefined)
        return next
    }

    // ------------------------------------------------------------------
    // Reading and editing — the window and the Control API share these
    // ------------------------------------------------------------------

    private readonly botExists = (name: string): boolean => this.deps.bots?.exists(name) ?? false

    view(job: CronJob, lastRun = this.deps.store.lastRun(job.id), apiOn = this.deps.apiOn, botExists = this.botExists): CronView {
        const parsed = parseCron(job.schedule)
        const apiOff = this.waitsForApi(job, apiOn)
        let problem: string | undefined
        if (!parsed.ok) problem = parsed.message
        else if (!job.enabled && job.stoppedReason) problem = job.stoppedReason
        else if (apiOff) problem = API_OFF_NOTE
        else if (job.mode === 'attach' && !this.deps.loops().projects.some((p) => p.id === job.loopProjectId)) {
            problem = 'the Loop project was removed'
        } else if (job.mode === 'bot' && !(job.bot && botExists(job.bot))) {
            problem = `there is no bot "${job.bot ?? ''}"`
        }
        return {
            ...job,
            nextRunAt: parsed.ok && job.enabled && !apiOff ? nextRun(parsed.schedule, this.now()) : null,
            lastRun,
            ...(problem ? { problem } : {}),
            ...(apiOff ? { apiOff: true } : {}),
            ...(job.mode !== 'bot' && job.ownerBot && this.deps.bots && !botExists(job.ownerBot) ? { ownerBotMissing: true } : {})
        }
    }

    /** Every job; the runs, the API's switch and the bots' folder read once: each read of the store reads all of config.json. */
    views(runs = this.deps.store.runs()): CronView[] {
        let on: boolean | undefined
        const apiOn = (): boolean => (on ??= this.deps.apiOn())
        let known: ((name: string) => boolean) | undefined
        const botExists = (name: string): boolean => (known ??= this.deps.bots?.lookup?.() ?? this.botExists)(name)
        return this.deps.store.list().map((job) => this.view(job, runs.find((run) => run.cronId === job.id) ?? null, apiOn, botExists))
    }

    state(): CronState {
        const runs = this.deps.store.runs()
        return { crons: this.views(runs), runs: runs.slice(0, 100) }
    }

    private missingFolder(input: CronInput, before?: CronJob): string | null {
        const folder = typeof input.cwd === 'string' ? input.cwd.trim() : ''
        const mode = input.mode ?? before?.mode ?? 'new'
        if (!folder || mode !== 'new' || folder === before?.cwd || !this.deps.hasFolder) return null
        if (!isAbsolute(folder)) return `cwd: ${folder} is not a whole path — give one that starts with /`
        return this.deps.hasFolder(folder) ? null : `cwd: there is no folder ${folder} on this Mac`
    }

    create(input: CronInput, createdBy: string): Checked<{ cron: CronView }> {
        const missing = this.missingFolder(input)
        if (missing) return { ok: false, message: missing }
        const made = this.deps.store.create(input, createdBy, this.now())
        return made.ok ? { ok: true, cron: this.view(made.job) } : made
    }

    /**
     * `seen`: the job as the form was opened on. What someone changed since is not put over: the job comes back as `changed`.
     * A form saves the job it was opened on, so `ref` is its id then, and never the name of another.
     */
    update(ref: string, input: CronInput, seen?: CronJob): Checked<{ cron: CronView }> & { changed?: CronView } {
        const job = seen ? this.deps.store.list().find((entry) => entry.id === ref) : this.deps.store.get(ref)
        if (!job) return { ok: false, message: 'no such job' }
        const edited = seen && this.deps.store.edited(job, input, this.now())
        if (edited?.ok && putsOverAChange(seen!, job, edited.job)) return { ok: false, message: 'the job was changed meanwhile', changed: this.view(job) }
        const missing = this.missingFolder(input, job)
        if (missing) return { ok: false, message: missing }
        const updated = this.deps.store.update(job.id, input, this.now())
        if (updated.ok) this.cancelTidyWaits('changed', job.id)
        return updated.ok ? { ok: true, cron: this.view(updated.job) } : updated
    }

    remove(ref: string): boolean {
        const job = this.deps.store.get(ref)
        if (!job) return false
        this.cancelTidyWaits('removed', job.id)
        return this.deps.store.remove(job.id)
    }

    get(ref: string): CronView | undefined {
        const job = this.deps.store.get(ref)
        return job ? this.view(job) : undefined
    }

    /** A job by its id only, with its runs, from one read of each. */
    withRuns(id: string): { cron: CronView; runs: CronRun[] } | null {
        const job = this.deps.store.list().find((entry) => entry.id === id)
        if (!job) return null
        const runs = this.deps.store.runs(id)
        return { cron: this.view(job, runs[0] ?? null), runs }
    }

    runs(ref: string): CronRun[] | undefined {
        const job = this.deps.store.get(ref)
        return job ? this.deps.store.runs(job.id) : undefined
    }

    /**
     * «Open session» on a run: focuses it in the main window (new) or shows the Loop tab on that loop (attach).
     * Showing a background session brings it into the lists (focusSession clears the hidden flag). A
     * session Autocron closed is resumed in a new one, which the run then points at — so «Talk here»
     * and the Chat follow it. False when the session is gone and there is nothing to resume.
     */
    /** For another Mac: the run's session is there to be shown, opened again when it was closed — no window comes forward here. */
    /** By the run, not its session: the other Mac may still show the session it had before it was opened again. */
    async openForOtherMac(cronId: string, runId: string): Promise<string | null> {
        const run = this.deps.store.runs().find((r) => r.cronId === cronId && r.id === runId)
        const now = run?.sessionId
        if (!run || !now) return null
        if (this.deps.background && this.deps.background.state(now).kind !== 'gone') {
            this.deps.background.reveal(now)
            return now
        }
        if (!run.conversation || !(await this.resume(run, true))) return null
        return this.deps.store.runs().find((r) => r.id === run.id)?.sessionId ?? null
    }

    async openSession(sessionId: string, terminal?: CronOpenTerminal): Promise<boolean> {
        if (this.deps.focusSession(sessionId, terminal)) return true
        const run = this.deps.store.runs().find((r) => r.sessionId === sessionId && r.conversation)
        return run ? this.resume(run) : false
    }

    /** Opens a closed run's conversation again, once however many ask. */
    private async resume(run: CronRun, quiet = false): Promise<boolean> {
        if (!run.conversation || !this.deps.background) return false
        const pending = this.resuming.get(run.id)
        if (pending) {
            await pending
            return true
        }
        const resuming = this.deps.background.resume(run.conversation, quiet)
        this.resuming.set(run.id, resuming)
        try {
            const resumedId = await resuming
            this.deps.store.updateRun(run.id, { sessionId: resumedId, closedAt: undefined })
            return true
        } finally {
            this.resuming.delete(run.id)
        }
    }
}
