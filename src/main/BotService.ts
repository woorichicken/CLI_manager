import { botCommandProgram, isBotName, withBotPreamble, type BotSessionRecord, type BotView, type BotWakeResult, type BotWakeWhy } from '../shared/bots'
import { ControlApiError } from './ControlApiService'
import { botExists, botHome, createBotHome, listBotNames, listIncompleteHomes, readBotCommand, readBotSession, writeBotSession } from './botHomes'
import { botMemoryView, botTidyDraftPrint, tidyBotMemory, tidyRunState, undoBotMemoryTidy, type BotTidyInput, type BotTidyResult, type BotUndoResult } from './botMemory'
import type { BotMemoryView, BotTidyDraftPrint } from '../shared/botMemoryTidy'
import type { TidyRunState } from './CronService'

/** The parts of a stored session a bot needs. */
export interface BotSessionInfo {
    id: string
    bot?: string
    cliToolName?: string
    cliSessionId?: string
    cliCommand?: string
}

/** What a wake's typing goes by: the input box must be empty, and (stillWanted) the request still current. */
export interface BotTypeGuard {
    stillWanted?: () => boolean
}

export interface BotOpenInput {
    path: string
    command: string
    name: string
    prompt: string
    bot: string
    client: string
    caller?: string
    guard: BotTypeGuard
}

export interface BotOpened {
    sessionId: string
    terminalStarted: boolean
    promptSent: boolean
    note?: string
    /** The guard refused the first message (input_busy, superseded): the wake answers with this refusal. */
    promptRefused?: { status: number; code: string; message: string }
}

export interface BotServiceDeps {
    root(): string
    sessions(): BotSessionInfo[]
    /** Open items and needs_you items assigned to `bot:<name>`. */
    itemCounts(name: string): { open: number; needsYou: number }
    /**
     * Types a line and presses Enter the Control API's way. Its refusals are thrown: a question on screen
     * (awaiting_input), text someone left in the input box (input_busy), a request no longer wanted (superseded).
     */
    send(sessionId: string, text: string, client: string, caller: string | undefined, guard: BotTypeGuard): Promise<boolean>
    /** Opens a session the Control API's way, carrying the bot mark and the lead role. */
    open(input: BotOpenInput): Promise<BotOpened>
    resumeCommand(agent: 'claude' | 'codex', conversationId: string, command: string | undefined): Promise<string>
    /** Writes `TerminalSession.bot` (null clears it) and tells the windows. */
    assign(sessionId: string, bot: string | null): void
    /** The session's shell has exited — a lead left like that is closed and the bot woken in a new session. */
    exited(sessionId: string): boolean
    /** Closes a session the way the Control API does (its conversation reaches the home first — noteSession). */
    close(sessionId: string): void
    /** New sessions are spawned by the main window, so it has to exist (Autocron's ensureMainWindow). */
    ensureWindow?(): Promise<void>
    now?(): number
}

/** A conversation the app knows how to resume (agentResumeCommand). */
const RESUMABLE_AGENTS = new Set(['claude', 'codex'])
const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** A mark change that found the session's bot changed under it takes the new bot's lane and tries again. */
const SET_BOT_ATTEMPTS = 5
/** A wake that found a session appear while it waited looks again — this many times at most. */
const WAKE_RECHECKS = 3

/**
 * Bots: list, create, mark a session as a bot's, and wake one — the one way a bot is woken, whoever asks
 * (`POST /v1/bots/:name/wake`, an Autocron job, an answered checklist item).
 *
 * Waking types into the bot's session when it has one (the Control API's input rules: a question on screen
 * refuses with 409 awaiting_input); a session whose shell has exited is closed first. Without one it opens a session in the bot's home: resuming the last
 * conversation from `.climanager/session.json`, or a new conversation whose first message starts with the
 * bot preamble. Wakes of one bot, and marking a session as that bot's, run one at a time on the bot's lane,
 * so a wake never opens a second session for a bot that got one meanwhile.
 */
export class BotService {
    private readonly lanes = new Map<string, Promise<unknown>>()

    constructor(private readonly deps: BotServiceDeps) {}

    private now(): number {
        return this.deps.now ? this.deps.now() : Date.now()
    }

    private sessionOf(name: string): BotSessionInfo | undefined {
        return this.deps.sessions().find((s) => s.bot === name)
    }

    view(name: string): BotView {
        const root = this.deps.root()
        const counts = this.deps.itemCounts(name)
        const home = botHome(root, name)
        return { name, home, sessionId: this.sessionOf(name)?.id ?? null, openItems: counts.open, needsYou: counts.needsYou, memory: this.memoryOrNull(home) }
    }

    private memoryOrNull(home: string): BotMemoryView | null {
        try {
            return botMemoryView(home)
        } catch {
            return null
        }
    }

    /** MEMORY.md's size and its last tidy-up. */
    memory(name: unknown): BotMemoryView {
        const bot = this.requireBot(name)
        return botMemoryView(botHome(this.deps.root(), bot))
    }

    /** Checks a tidy-up draft and, unless dry, writes it (src/main/botMemory.ts) — one at a time per bot, apart from its wakes. */
    tidyMemory(name: unknown, input: Pick<BotTidyInput, 'draft' | 'dry' | 'expect' | 'proceed'>): Promise<BotTidyResult> {
        const bot = this.requireBot(name)
        return this.onLane(`${bot}#memory`, () => tidyBotMemory(botHome(this.deps.root(), bot), { ...input, now: this.now() }))
    }

    /** The bot's draft.json as it is now (null: none) — a tidy run notes it before the wake. */
    tidyDraftPrint(name: string): BotTidyDraftPrint | null {
        return botTidyDraftPrint(botHome(this.deps.root(), this.requireBot(name)))
    }

    /** Where a tidy run stands since it woke the bot (Autocron's tidy task). */
    tidyRunState(name: string, since: number, before: BotTidyDraftPrint | null): TidyRunState {
        return tidyRunState(botHome(this.deps.root(), this.requireBot(name)), since, before)
    }

    undoMemoryTidy(name: unknown): Promise<BotUndoResult> {
        const bot = this.requireBot(name)
        return this.onLane(`${bot}#memory`, () => undoBotMemoryTidy(botHome(this.deps.root(), bot), this.now()))
    }

    /** `incomplete`: bot-named folders whose creation never finished and that the app will not clear (someone's file is in them). */
    list(): { root: string; bots: BotView[]; incomplete: Array<{ name: string; path: string }> } {
        const root = this.deps.root()
        const bots = listBotNames(root).map((name) => this.view(name))
        return { root, bots, incomplete: listIncompleteHomes(root) }
    }

    exists(name: string): boolean {
        return botExists(this.deps.root(), name)
    }

    create(input: { name: unknown; soul?: unknown; command?: unknown }): BotView {
        const made = createBotHome(this.deps.root(), input)
        if (!made.ok) throw new ControlApiError(made.code === 'bot_exists' || made.code === 'bot_home_incomplete' ? 409 : 400, made.code, made.message)
        return this.view(input.name as string)
    }

    private requireBot(name: unknown): string {
        if (!isBotName(name)) throw new ControlApiError(400, 'bad_name', 'A bot name is lowercase letters, digits and dashes.')
        if (!this.exists(name)) throw new ControlApiError(404, 'bot_not_found', `No bot "${name}" (no ${name}/SOUL.md in ${this.deps.root()}).`)
        return name
    }

    /** Runs `work` after every earlier wake or mark change of this bot has settled. */
    private onLane<T>(bot: string, work: () => Promise<T> | T): Promise<T> {
        return this.onLanes([bot], work)
    }

    /**
     * Runs `work` once every earlier run on each of these lanes has settled. The lanes are taken in name order
     * and all at once, so a run never waits on one registered after it — two swaps in opposite directions
     * (A → B, B → A) finish in turn instead of waiting on each other.
     */
    private onLanes<T>(bots: string[], work: () => Promise<T> | T): Promise<T> {
        const names = [...new Set(bots)].sort()
        const previous = Promise.all(names.map((name) => (this.lanes.get(name) ?? Promise.resolve()).catch(() => undefined)))
        const run = previous.then(work)
        for (const name of names) this.lanes.set(name, run)
        void run.finally(() => {
            for (const name of names) if (this.lanes.get(name) === run) this.lanes.delete(name)
        }).catch(() => undefined)
        return run
    }

    /**
     * Marks a session as the bot's, or (null) clears its mark. A bot has at most one session. Waits on the bot's
     * lane (the old bot's to clear, the new one's to set), so it never races a wake that is opening a session.
     */
    async setSessionBot(sessionId: string, name: unknown): Promise<{ sessionId: string; bot: string | null }> {
        const clear = name === null || name === '' || name === 'none'
        const bot = clear ? null : this.requireBot(name)
        const found = this.deps.sessions().find((s) => s.id === sessionId)
        if (!found) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
        let held: BotSessionInfo = found
        for (let attempt = 0; attempt < SET_BOT_ATTEMPTS; attempt++) {
            const expected: string | undefined = held.bot
            if (clear && !expected) return { sessionId, bot: null }
            const lanes: string[] = [...(expected ? [expected] : []), ...(bot ? [bot] : [])]
            type Outcome = { sessionId: string; bot: string | null } | { stale: BotSessionInfo }
            const outcome: Outcome = await this.onLanes(lanes, (): Outcome => {
                const session = this.deps.sessions().find((s) => s.id === sessionId)
                if (!session) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
                if (session.bot && session.bot !== expected && session.bot !== bot) return { stale: session }
                if (!bot) {
                    if (session.bot) {
                        this.noteSession(session)
                        this.deps.assign(sessionId, null)
                    }
                    return { sessionId, bot: null }
                }
                return this.setSessionBotNow(sessionId, bot)
            })
            if (!('stale' in outcome)) return outcome
            held = outcome.stale
        }
        throw new ControlApiError(409, 'busy', `The session's bot kept changing while ${sessionId} was being marked. Try again.`)
    }

    private setSessionBotNow(sessionId: string, bot: string): { sessionId: string; bot: string | null } {
        const session = this.deps.sessions().find((s) => s.id === sessionId)
        if (!session) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
        if (session.bot === bot) return { sessionId, bot }
        const other = this.sessionOf(bot)
        if (other) throw new ControlApiError(409, 'bot_has_session', `${bot} already has a session (${other.id}). Close it or clear its bot first.`)
        this.deps.assign(sessionId, bot)
        this.noteSession({ ...session, bot })
        return { sessionId, bot }
    }

    /**
     * Keeps the bot's last conversation in its home (`.climanager/session.json`) — called when a session's
     * conversation id is found and when the session closes. Sessions that are no bot's are left alone.
     */
    noteSession(session: BotSessionInfo | undefined): void {
        if (!session?.bot || !session.cliSessionId || !session.cliToolName) return
        if (!this.exists(session.bot)) return
        const program = botCommandProgram(session.cliCommand)
        const record: BotSessionRecord = {
            agent: session.cliToolName,
            conversationId: session.cliSessionId,
            ...(program ? { command: program } : {}),
            at: this.now()
        }
        const home = botHome(this.deps.root(), session.bot)
        const before = readBotSession(home)
        if (before && before.agent === record.agent && before.conversationId === record.conversationId && before.command === record.command) return
        try {
            writeBotSession(home, record)
        } catch (error) {
            console.warn(`[bots] could not keep ${session.bot}'s conversation:`, error)
        }
    }

    /**
     * `guard.stillWanted` is asked when the wake's turn comes and again right before anything is typed; false
     * refuses with 409 superseded (a newer answer to the same item replaced this one).
     */
    async wake(name: unknown, prompt: unknown, why: BotWakeWhy, origin: { client: string; caller?: string }, guard: BotTypeGuard = {}): Promise<BotWakeResult> {
        const bot = this.requireBot(name)
        if (typeof prompt !== 'string' || !prompt.trim()) throw new ControlApiError(400, 'bad_request', 'prompt is required.')
        return this.onLane(bot, () => {
            if (guard.stillWanted && !guard.stillWanted()) {
                throw new ControlApiError(409, 'superseded', 'A newer request replaced this one before its turn came.')
            }
            return this.wakeNow(bot, prompt.trim(), why, origin, guard, WAKE_RECHECKS)
        })
    }

    private async wakeNow(bot: string, prompt: string, why: BotWakeWhy, origin: { client: string; caller?: string }, guard: BotTypeGuard, rechecks: number): Promise<BotWakeResult> {
        console.log(`[bots] wake ${bot} (${why}, ${origin.client})`)
        let live = this.sessionOf(bot)
        if (live && this.deps.exited(live.id)) {
            console.log(`[bots] ${bot}'s session ${live.id} has exited — closing it to open a new one`)
            this.deps.close(live.id)
            live = this.sessionOf(bot)
        }
        if (live) {
            const submitted = await this.deps.send(live.id, prompt, origin.client, origin.caller, guard)
            return {
                status: 'typed',
                sessionId: live.id,
                promptSent: submitted,
                ...(submitted ? {} : { note: 'The prompt is in the input box but was not submitted. Press Enter there.' })
            }
        }
        await this.deps.ensureWindow?.()
        const home = botHome(this.deps.root(), bot)
        const command = readBotCommand(home)
        const last = readBotSession(home)
        const resumable = last && RESUMABLE_AGENTS.has(last.agent) && CONVERSATION_ID.test(last.conversationId)
        const startCommand = resumable ? await this.deps.resumeCommand(last.agent as 'claude' | 'codex', last.conversationId, resumeBase(command, last.command)) : command
        if (this.sessionOf(bot) && rechecks > 0) return this.wakeNow(bot, prompt, why, origin, guard, rechecks - 1)
        if (guard.stillWanted && !guard.stillWanted()) {
            throw new ControlApiError(409, 'superseded', 'A newer request replaced this one before a session was opened.')
        }
        const opened = await this.deps.open({
            path: home,
            command: startCommand,
            name: bot,
            prompt: resumable ? prompt : withBotPreamble(bot, prompt),
            bot,
            client: origin.client,
            ...(origin.caller ? { caller: origin.caller } : {}),
            guard
        })
        if (!opened.terminalStarted) {
            throw new ControlApiError(409, 'not_started', opened.note ?? `The session for ${bot} was added but its terminal did not start.`)
        }
        if (opened.promptRefused) {
            const { status, code, message } = opened.promptRefused
            throw new ControlApiError(status, code, `${message} The session ${opened.sessionId} was opened for ${bot}; its first message was not sent.`)
        }
        return {
            status: resumable ? 'resumed' : 'opened',
            sessionId: opened.sessionId,
            promptSent: opened.promptSent,
            ...(opened.note ? { note: opened.note } : {})
        }
    }
}

export function resumeBase(command: string, lastProgram: string | undefined): string {
    if (!lastProgram || botCommandProgram(command) === lastProgram) return command
    return lastProgram
}
