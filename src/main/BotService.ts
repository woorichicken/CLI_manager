import { isBotName, withBotPreamble, type BotSessionRecord, type BotView, type BotWakeResult, type BotWakeWhy } from '../shared/bots'
import { ControlApiError } from './ControlApiService'
import { botExists, botHome, createBotHome, listBotNames, readBotCommand, readBotSession, writeBotSession } from './botHomes'

/** The parts of a stored session a bot needs. */
export interface BotSessionInfo {
    id: string
    bot?: string
    cliToolName?: string
    cliSessionId?: string
    cliCommand?: string
}

export interface BotOpenInput {
    path: string
    command: string
    name: string
    prompt: string
    bot: string
    client: string
    caller?: string
}

export interface BotOpened {
    sessionId: string
    terminalStarted: boolean
    promptSent: boolean
    note?: string
}

export interface BotServiceDeps {
    root(): string
    sessions(): BotSessionInfo[]
    /** Open items and needs_you items assigned to `bot:<name>`. */
    itemCounts(name: string): { open: number; needsYou: number }
    /** Types a line and presses Enter the Control API's way (its refusals — a question on screen — are thrown). */
    send(sessionId: string, text: string, client: string, caller?: string): Promise<boolean>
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

/**
 * Bots: list, create, mark a session as a bot's, and wake one — the one way a bot is woken, whoever asks
 * (`POST /v1/bots/:name/wake`, an Autocron job, an answered checklist item).
 *
 * Waking types into the bot's session when it has one (the Control API's input rules: a question on screen
 * refuses with 409 awaiting_input); a session whose shell has exited is closed first. Without one it opens a session in the bot's home: resuming the last
 * conversation from `.climanager/session.json`, or a new conversation whose first message starts with the
 * bot preamble. Wakes of one bot run one at a time, so two at once never open two sessions.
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
        return { name, home: botHome(root, name), sessionId: this.sessionOf(name)?.id ?? null, openItems: counts.open, needsYou: counts.needsYou }
    }

    list(): { root: string; bots: BotView[] } {
        const root = this.deps.root()
        return { root, bots: listBotNames(root).map((name) => this.view(name)) }
    }

    exists(name: string): boolean {
        return botExists(this.deps.root(), name)
    }

    create(input: { name: unknown; soul?: unknown; command?: unknown }): BotView {
        const made = createBotHome(this.deps.root(), input)
        if (!made.ok) throw new ControlApiError(made.code === 'bot_exists' ? 409 : 400, made.code, made.message)
        return this.view(input.name as string)
    }

    private requireBot(name: unknown): string {
        if (!isBotName(name)) throw new ControlApiError(400, 'bad_name', 'A bot name is lowercase letters, digits and dashes.')
        if (!this.exists(name)) throw new ControlApiError(404, 'bot_not_found', `No bot "${name}" (no ${name}/SOUL.md in ${this.deps.root()}).`)
        return name
    }

    /** Marks a session as the bot's, or (null) clears its mark. A bot has at most one session. */
    setSessionBot(sessionId: string, name: unknown): { sessionId: string; bot: string | null } {
        const session = this.deps.sessions().find((s) => s.id === sessionId)
        if (!session) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
        if (name === null || name === '' || name === 'none') {
            if (session.bot) {
                this.noteSession(session)
                this.deps.assign(sessionId, null)
            }
            return { sessionId, bot: null }
        }
        const bot = this.requireBot(name)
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
        const record: BotSessionRecord = {
            agent: session.cliToolName,
            conversationId: session.cliSessionId,
            ...(session.cliCommand ? { command: session.cliCommand } : {}),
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

    async wake(name: unknown, prompt: unknown, why: BotWakeWhy, origin: { client: string; caller?: string }): Promise<BotWakeResult> {
        const bot = this.requireBot(name)
        if (typeof prompt !== 'string' || !prompt.trim()) throw new ControlApiError(400, 'bad_request', 'prompt is required.')
        const previous = this.lanes.get(bot) ?? Promise.resolve()
        const run = previous.catch(() => undefined).then(() => this.wakeNow(bot, prompt.trim(), why, origin))
        this.lanes.set(bot, run)
        void run.finally(() => {
            if (this.lanes.get(bot) === run) this.lanes.delete(bot)
        }).catch(() => undefined)
        return run
    }

    private async wakeNow(bot: string, prompt: string, why: BotWakeWhy, origin: { client: string; caller?: string }): Promise<BotWakeResult> {
        console.log(`[bots] wake ${bot} (${why}, ${origin.client})`)
        let live = this.sessionOf(bot)
        if (live && this.deps.exited(live.id)) {
            console.log(`[bots] ${bot}'s session ${live.id} has exited — closing it to open a new one`)
            this.deps.close(live.id)
            live = this.sessionOf(bot)
        }
        if (live) {
            const submitted = await this.deps.send(live.id, prompt, origin.client, origin.caller)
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
        const opened = await this.deps.open({
            path: home,
            command: resumable ? await this.deps.resumeCommand(last.agent as 'claude' | 'codex', last.conversationId, last.command ?? command) : command,
            name: bot,
            prompt: resumable ? prompt : withBotPreamble(bot, prompt),
            bot,
            client: origin.client,
            ...(origin.caller ? { caller: origin.caller } : {})
        })
        if (!opened.terminalStarted) {
            throw new ControlApiError(409, 'not_started', opened.note ?? `The session for ${bot} was added but its terminal did not start.`)
        }
        return {
            status: resumable ? 'resumed' : 'opened',
            sessionId: opened.sessionId,
            promptSent: opened.promptSent,
            ...(opened.note ? { note: opened.note } : {})
        }
    }
}
