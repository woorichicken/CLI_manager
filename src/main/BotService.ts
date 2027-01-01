import { BOT_SESSION_FROM_ROW_CODE, BOT_SESSION_FROM_ROW_MESSAGE, assigneeKey, botCommandProgram, isBotName, type BotDetails, type BotOpenResult, type BotPictureView, type BotProfile, type BotSessionRecord, type BotView, type BotWakeResult, type BotWakeWhy } from '../shared/bots'
import { realpathSync } from 'fs'
import { resolve } from 'path'
import { ControlApiError } from './ControlApiService'
import { botExists, botHome, createBotHome, listBotNames, listIncompleteHomes, readBotNames, readBotCommand, readBotDetails, readBotSession, retireBotSession, writeBotSession } from './botHomes'
import { botMemoryView, botTidyDraftPrint, botTidyRequest, tidyBotMemory, tidyRunState, undoBotMemoryTidy, type BotTidyInput, type BotTidyResult, type BotUndoResult } from './botMemory'
import { isBotTextName, saveBotCommand, saveBotText } from './botEdit'
import { botPictureView, pictureDataUrl, readBotPicture, checkedBotProfile, readBotProfile, saveBotProfile, type BotPictureBytes, type BotProfileInput, type ShrinkPng } from './botProfile'
import type { NamedFiles } from './namedFiles'
import type { BotMemoryView, BotTidyDraftPrint } from '../shared/botMemoryTidy'
import type { ChecklistAssignee } from '../shared/types'
import { decideAgentCommand } from '../shared/agentCommand'
import { CronChangedError, type TidyRunState } from './CronService'

/** The parts of a stored session a bot needs. */
export interface BotSessionInfo {
    id: string
    bot?: string
    cliToolName?: string
    cliSessionId?: string
    cliCommand?: string
    claudeConfigDir?: string
    /** Opened on a new conversation: the first message still owes the preamble. */
    botPreamble?: boolean
    /**
     * The folder of the workspace it is stored in, when that is a top-level workspace (not a worktree, not the
     * Playground). A bot's own session is the one marked for it in its home workspace.
     */
    workspacePath?: string
}

/** What a wake's typing goes by: the input box must be empty, and (stillWanted) the request still current. */
export interface BotTypeGuard {
    requireForeground?: boolean | 'not-shell'
    stillWanted?: () => boolean
    personWords?: true
}

export interface BotOpenInput {
    path: string
    command: string
    name: string
    /** '' for none: the session opens and nothing is typed (BotService.open). */
    prompt: string
    bot: string
    /**
     * A new conversation: the session owes the preamble (TerminalSession.botPreamble) to its first message — the
     * prompt here, or the first the Chat sends, whichever is typed first (decided in the session's typing lane).
     */
    preamble?: boolean
    /** A resume: the conversation the session goes on with, stored once its terminal has started so its Chat reads it at once. */
    conversation?: { agent: 'claude' | 'codex'; id: string; command: string; claudeConfigDir?: string }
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
    promptRefused?: { status: number; code: string; message: string; written?: boolean }
}

export interface BotServiceDeps {
    root(): string
    sessions(): BotSessionInfo[]
    /** Open items and needs_you items assigned to `bot:<name>`. */
    itemCounts(name: string): { open: number; needsYou: number; read?: number }
    /**
     * Types a line and presses Enter the Control API's way, with the preamble in front while the session owes it.
     * Its refusals are thrown: a question on screen (awaiting_input), text someone left in the input box
     * (input_busy), a request no longer wanted (superseded), too long with the preamble (too_long_with_preamble).
     */
    send(sessionId: string, text: string, client: string, caller: string | undefined, guard: BotTypeGuard): Promise<boolean>
    /** Opens a session the Control API's way, carrying the bot mark and the lead role. */
    open(input: BotOpenInput): Promise<BotOpened>
    resumeCommand(agent: 'claude' | 'codex', conversationId: string, command: string | undefined, claudeConfigDir?: string): Promise<string>
    /** Keep the bot's children for its next session before clearing the mark on a failed resume. */
    parkBotChildren?(sessionId: string): void
    /** Writes `TerminalSession.bot` (null clears it) and tells the windows. */
    assign(sessionId: string, bot: string | null): void
    /** The session's shell has exited — a lead left like that is closed and the bot woken in a new session. */
    exited(sessionId: string): boolean
    /** Closes a session the way the Control API does (its conversation reaches the home first — noteSession). */
    close(sessionId: string): void
    /** Ends for good a session of `bot` that still waits for Undo (decision 0036): one bot, one session. */
    endWaiting?(bot: string): void
    /** The folders of the registered top-level workspaces at `home` — the same folder through a link too (samePlace). */
    homeWorkspacePaths?(home: string): string[]
    /**
     * The bot's session opened in its home and its terminal started — what hung under the bot's last session is put back
     * under this one (SessionRelations.noteBotSession, decision 0027 2026-12-20).
     */
    sessionStarted?(bot: string, sessionId: string): void
    /** New sessions are spawned by the main window, so it has to exist (Autocron's ensureMainWindow). */
    ensureWindow?(): Promise<void>
    now?(): number
    /** A picture too large to keep, made small (Electron's nativeImage). Without it only one already small is taken. */
    shrinkPicture?: ShrinkPng
    /** Opens the files a caller names. */
    files?: NamedFiles
    /**
     * What `list()` reads, once for all its bots: the sessions, the item counts and the home workspaces taken from one
     * read of the store. Without it `list()` asks `sessions`, `itemCounts` and `homeWorkspacePaths` per bot.
     */
    listing?(): BotListing
}

/** One `list()` call's reads, shared by its bots and dropped when it returns. */
export interface BotListing {
    sessions: BotSessionInfo[]
    itemCounts(name: string): { open: number; needsYou: number; read?: number }
    homeWorkspacePaths(home: string): string[]
}

/** The stored workspace fields a bot's session and home are told by. */
export interface BotWorkspaceInfo<S> {
    path: string
    parentWorkspaceId?: string
    isPlayground?: boolean
    sessions?: S[]
}

/** Every stored session, with its workspace folder when that is a top-level workspace (BotSessionInfo.workspacePath). */
export function botSessionsIn<S extends object>(workspaces: ReadonlyArray<BotWorkspaceInfo<S>>): Array<S & { workspacePath?: string }> {
    return workspaces.flatMap((w) => (w.sessions ?? []).map((s) => (w.parentWorkspaceId || w.isPlayground ? s : { ...s, workspacePath: w.path })))
}

/**
 * The folders of the top-level workspaces registered at a home, in stored order — each workspace's real place found
 * once for every home asked of the returned function.
 */
export function botHomeWorkspaceFinder(workspaces: ReadonlyArray<BotWorkspaceInfo<unknown>>, workspacePlace = realPlace): (home: string) => string[] {
    let places: Array<{ path: string; place: string }> | null = null
    return (home) => {
        places ??= workspaces.filter((w) => !w.parentWorkspaceId && !w.isPlayground).map((w) => ({ path: w.path, place: workspacePlace(w.path) }))
        const place = realPlace(home)
        return places.filter((w) => w.place === place).map((w) => w.path)
    }
}

/**
 * Open items and needs_you items per bot from one pass over the items (ChecklistStore.items), read when the first bot
 * is asked — a list with no bots reads no checklists. An item counts for a bot when its assignee is that bot (sameAssignee's key).
 */
export function botItemCounter(readItems: () => ReadonlyArray<{ item: { assignee?: ChecklistAssignee; status?: string; ask?: { readAt?: number | null } } }>): (name: string) => { open: number; needsYou: number; read?: number } {
    let counts: Map<string, { open: number; needsYou: number; read?: number }> | null = null
    return (name) => {
        if (!counts) {
            counts = new Map()
            for (const { item } of readItems()) {
                if (item.assignee === undefined) continue
                const key = assigneeKey(item.assignee)
                const count = counts.get(key) ?? { open: 0, needsYou: 0 }
                count.open += 1
                if (item.status === 'needs_you') {
                    count.needsYou += 1
                    if (item.ask?.readAt) count.read = (count.read ?? 0) + 1
                }
                counts.set(key, count)
            }
        }
        return { ...(counts.get(assigneeKey({ kind: 'bot', name })) ?? { open: 0, needsYou: 0 }) }
    }
}

/** A conversation the app knows how to resume (agentResumeCommand). */
const RESUMABLE_AGENTS = new Set(['claude', 'codex'])
const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** A mark change that found the session's bot changed under it takes the new bot's lane and tries again. */
const SET_BOT_ATTEMPTS = 5
const PROFILE_PARTS = ['displayName', 'picture'] as const
/** A wake that found a session appear while it waited looks again — this many times at most. */
const WAKE_RECHECKS = 3

/**
 * Bots: list, create, open one's session, and wake one — the one way a bot is woken, whoever asks
 * (`POST /v1/bots/:name/wake`, an Autocron job, an answered checklist item).
 *
 * Waking types into the bot's session when it has one (the Control API's input rules: a question on screen
 * refuses with 409 awaiting_input); a session whose shell has exited is closed first. Without one it opens a session in the bot's home: resuming the last
 * conversation from `.climanager/session.json`, or a new conversation whose first message starts with the
 * bot preamble. Opening (its sidebar row, `POST /v1/bots/:name/open`) does the same with nothing typed.
 * One bot, one session (2026-12-18): only these open it, in its home; another session is never made a bot's — its
 * mark can only be cleared. Opens, wakes and clears of one bot run one at a time on the bot's lane, so a second
 * session is never opened for a bot that got one meanwhile.
 */
export class BotService {
    private readonly lanes = new Map<string, Promise<unknown>>()
    private profilesAsked = 0
    private readonly profilesSaved = new Map<string, Record<(typeof PROFILE_PARTS)[number], number>>()

    constructor(private readonly deps: BotServiceDeps) {}

    private now(): number {
        return this.deps.now ? this.deps.now() : Date.now()
    }

    /**
     * Whether `session` is its bot's own: marked for it and stored in its home workspace, the folder compared as it
     * really is (a bots folder reached through a link is the same place). The sidebar row's rule (renderer
     * utils/bots botOwnSession, from `homeWorkspacePaths`).
     */
    private isOwnSession(session: BotSessionInfo, root = this.deps.root()): boolean {
        return Boolean(session.bot && session.workspacePath !== undefined && samePlace(session.workspacePath, botHome(root, session.bot)))
    }

    private sessionOf(name: string): BotSessionInfo | undefined {
        return this.sessionIn(this.deps.sessions(), name, this.deps.root())
    }

    private sessionIn(sessions: BotSessionInfo[], name: string, root: string): BotSessionInfo | undefined {
        return sessions.find((s) => s.bot === name && this.isOwnSession(s, root))
    }

    /** One bot, read now — `create` shows the home it has just made. */
    view(name: string): BotView {
        const deps = this.deps
        return this.viewIn(name, deps.root(), {
            get sessions() {
                return deps.sessions()
            },
            itemCounts: (bot) => deps.itemCounts(bot),
            homeWorkspacePaths: (home) => deps.homeWorkspacePaths?.(home) ?? []
        })
    }

    private viewIn(name: string, root: string, listing: BotListing): BotView {
        const counts = listing.itemCounts(name)
        const home = botHome(root, name)
        const own = this.sessionIn(listing.sessions, name, root)
        return {
            name,
            home,
            ...readBotProfile(home),
            homeWorkspacePaths: listing.homeWorkspacePaths(home),
            sessionId: own?.id ?? null,
            ...(own?.botPreamble ? { preambleOwed: true as const } : {}),
            openItems: counts.open,
            needsYou: counts.needsYou,
            needsYouRead: counts.read ?? 0,
            memory: this.memoryOrNull(home)
        }
    }

    /**
     * Takes the mark off sessions marked for a bot outside its home (from before a bot was one session): they stay as
     * plain sessions, their conversations not the bot's. On each bot's lane, so it never races an open — the lane
     * reads the sessions again; `sessions` only picks which bots to look at.
     */
    releaseStrayMarks(sessions = this.deps.sessions(), root = this.deps.root()): Promise<void> {
        const bots = [...new Set(sessions.filter((s) => s.bot && !this.isOwnSession(s, root)).map((s) => s.bot!))]
        return Promise.all(bots.map((bot) => this.onLane(bot, () => this.releaseStrayOf(bot))
            .catch((error) => console.warn(`[bots] could not take ${bot}'s stray marks off`, error)))).then(() => undefined)
    }

    /** On the bot's lane: its marks outside its home taken off. */
    private releaseStrayOf(bot: string): void {
        for (const session of this.deps.sessions()) {
            if (session.bot !== bot || this.isOwnSession(session)) continue
            console.log(`[bots] ${session.id} was marked for ${bot} outside its home — the mark is taken off`)
            this.deps.assign(session.id, null)
        }
    }

    /** Each bot's own session now (one marked for it in its home), as `isOwnSession` tells them. */
    ownSessions(): Array<{ bot: string; sessionId: string }> {
        const root = this.deps.root()
        return this.deps.sessions().filter((s) => this.isOwnSession(s, root)).map((s) => ({ bot: s.bot!, sessionId: s.id }))
    }

    private memoryOrNull(home: string): BotMemoryView | null {
        try {
            return botMemoryView(home)
        } catch {
            return null
        }
    }

    /** The bot screen's read of the home: the command a wake starts, SOUL.md and MEMORY.md (masked, cut). */
    details(name: unknown): BotDetails {
        return readBotDetails(this.deps.root(), this.requireBot(name))
    }

    /** A person's edit of SOUL.md or MEMORY.md on the bot screen (src/main/botEdit.ts), on the lane its tidy-ups take. */
    async saveText(name: unknown, file: unknown, input: { text: unknown; revision: unknown }): Promise<BotDetails> {
        const bot = this.requireBot(name)
        if (!isBotTextName(file)) throw new ControlApiError(404, 'unknown_file', 'The files edited here are memory (MEMORY.md) and soul (SOUL.md).')
        await this.onLane(`${bot}#memory`, async () => saveBotText(botHome(this.deps.root(), bot), file, input))
        return this.details(bot)
    }

    /** The command a wake starts, in bot.json — used from the next session the bot opens. */
    async saveCommand(name: unknown, input: { command: unknown; revision: unknown }): Promise<BotDetails> {
        const bot = this.requireBot(name)
        await this.onLane(`${bot}#memory`, async () => saveBotCommand(botHome(this.deps.root(), bot), input))
        return this.details(bot)
    }

    /**
     * How the bot is shown: `displayName` and its picture, in its home. Its name stays. The picture's file is read before
     * the lane is taken, and a change asked for later that was saved meanwhile is not undone by this one.
     */
    async saveProfile(name: unknown, input: BotProfileInput): Promise<BotView> {
        const bot = this.requireBot(name)
        const asked = ++this.profilesAsked
        const change = await checkedBotProfile(input, this.deps.shrinkPicture ?? (() => null), this.deps.files)
        await this.onLane(`${bot}#memory`, () => {
            const home = botHome(this.deps.root(), this.requireBot(bot))
            const saved = this.profilesSaved.get(bot) ?? { displayName: 0, picture: 0 }
            for (const part of PROFILE_PARTS) if (saved[part] > asked) delete change[part]
            const parts = PROFILE_PARTS.filter((part) => change[part] !== undefined)
            if (parts.length === 0) return
            saveBotProfile(home, change)
            for (const part of parts) saved[part] = asked
            this.profilesSaved.set(bot, saved)
        })
        return this.view(bot)
    }

    /** The bot's picture and what it is, or null where it has none that can be drawn. */
    picture(name: unknown): (BotPictureView & { picture: string }) | null {
        const view = botPictureView(botHome(this.deps.root(), this.requireBot(name)))
        if (!view) return null
        const { bytesOf, ...rest } = view
        return { ...rest, picture: pictureDataUrl({ bytes: bytesOf, kind: view.type }) }
    }

    pictureBytes(name: unknown): BotPictureBytes | null {
        return readBotPicture(botHome(this.deps.root(), this.requireBot(name)))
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

    /** What a tidy run types to the bot: the request, this run's limit and the last refusal. */
    tidyPrompt(name: string): string {
        return botTidyRequest(botHome(this.deps.root(), this.requireBot(name)))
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
    list(snapshot?: BotListing): { root: string; bots: BotView[]; incomplete: Array<{ name: string; path: string }> } {
        const root = this.deps.root()
        const listing = snapshot ?? this.deps.listing?.() ?? {
            sessions: this.deps.sessions(),
            itemCounts: (name: string) => this.deps.itemCounts(name),
            homeWorkspacePaths: (home: string) => this.deps.homeWorkspacePaths?.(home) ?? []
        }
        void this.releaseStrayMarks(listing.sessions, root)
        const bots = listBotNames(root).map((name) => this.viewIn(name, root, listing))
        return { root, bots, incomplete: listIncompleteHomes(root) }
    }

    /** The bots and their homes, read only — no memory read, no mark taken off, no working folder cleared. */
    homes(): Array<Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths' | keyof BotProfile>> {
        const root = this.deps.root()
        const names = readBotNames(root)
        if (names.length === 0) return []
        const paths = this.deps.listing?.().homeWorkspacePaths ?? ((home: string) => this.deps.homeWorkspacePaths?.(home) ?? [])
        return names.map((name) => {
            const home = botHome(root, name)
            return { name, home, ...readBotProfile(home), homeWorkspacePaths: paths(home) }
        })
    }

    exists(name: string): boolean {
        return this.lookup()(name)
    }

    /** Whether a bot is there, for many names from one read of where the bots are. */
    lookup(): (name: string) => boolean {
        const root = this.deps.root()
        return (name) => botExists(root, name)
    }

    create(input: { name: unknown; soul?: unknown; command?: unknown }): BotView {
        const made = createBotHome(this.deps.root(), input)
        if (!made.ok) throw new ControlApiError(made.code === 'bot_exists' || made.code === 'bot_home_incomplete' ? 409 : 400, made.code, made.message)
        return this.view(input.name as string)
    }

    private requireBot(name: unknown): string {
        if (typeof name !== 'string') throw new ControlApiError(400, 'bad_request', 'name must be a string.')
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
     * Clears a session's bot mark (null, '' or 'none'); the session stays. A bot name is refused (409
     * bot_sessions_open_from_the_bot): a bot's session is opened by `open` or `wake`, in its home. Waits on the bot's
     * lane, so it never races an open or a wake of that bot.
     */
    async setSessionBot(sessionId: string, name: unknown): Promise<{ sessionId: string; bot: string | null }> {
        if (name !== null && typeof name !== 'string') throw new ControlApiError(400, 'bad_request', 'bot must be null (to clear it).')
        const clear = name === null || name === '' || name === 'none'
        if (!clear) throw new ControlApiError(409, BOT_SESSION_FROM_ROW_CODE, BOT_SESSION_FROM_ROW_MESSAGE)
        const found = this.deps.sessions().find((s) => s.id === sessionId)
        if (!found) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
        let held: BotSessionInfo = found
        for (let attempt = 0; attempt < SET_BOT_ATTEMPTS; attempt++) {
            const expected = held.bot
            if (!expected) return { sessionId, bot: null }
            type Outcome = { sessionId: string; bot: null } | { stale: BotSessionInfo }
            const outcome: Outcome = await this.onLane(expected, (): Outcome => {
                const session = this.deps.sessions().find((s) => s.id === sessionId)
                if (!session) throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
                if (session.bot && session.bot !== expected) return { stale: session }
                if (session.bot) {
                    this.noteSession(session)
                    this.deps.assign(sessionId, null)
                }
                return { sessionId, bot: null }
            })
            if (!('stale' in outcome)) return outcome
            held = outcome.stale
        }
        throw new ControlApiError(409, 'busy', `The session's bot kept changing while ${sessionId} was being cleared. Try again.`)
    }

    retireMissingConversation(bot: string, sessionId: string, id: string): boolean {
        const session = this.sessionOf(bot)
        if (session?.id !== sessionId || (session.cliSessionId && session.cliSessionId !== id)) return false
        if (!retireBotSession(botHome(this.deps.root(), bot), id)) return false
        this.deps.parkBotChildren?.(sessionId)
        // Leave the shell alone. Persistently unmark it so closing or restoring it cannot save the missing id again.
        this.deps.assign(sessionId, null)
        return true
    }

    /**
     * Keeps the bot's last conversation in its home (`.climanager/session.json`) — called when a session's
     * conversation id is found, when its preamble goes and when the session closes. Sessions that are no bot's are
     * left alone, and so is one still owing the preamble: nothing was said there yet, so the next open starts a new
     * conversation with the preamble instead of resuming an empty one. Only the bot's own session (stored in its
     * home, as it is stored now) is kept — one marked elsewhere never writes over the home's.
     */
    noteSession(session: BotSessionInfo | undefined): void {
        if (!session?.bot || !session.cliSessionId || !session.cliToolName || session.botPreamble) return
        const placed = this.deps.sessions().find((s) => s.id === session.id)
        if (!placed || !this.isOwnSession({ ...session, workspacePath: placed.workspacePath })) return
        if (!this.exists(session.bot)) return
        const home = botHome(this.deps.root(), session.bot)
        const program = botCommandProgram(session.cliCommand)
        const own = readBotCommand(home)
        const ranOwnWords = [own, decideAgentCommand(own, 'claude').storedCommand].includes(session.cliCommand ?? '')
        const record: BotSessionRecord = {
            agent: session.cliToolName,
            conversationId: session.cliSessionId,
            ...(program ? { command: program } : {}),
            ...(session.claudeConfigDir ? { claudeConfigDir: session.claudeConfigDir, ...(ranOwnWords ? {} : { otherWords: true }) } : {}),
            at: this.now()
        }
        const before = readBotSession(home)
        if (before && before.agent === record.agent && before.conversationId === record.conversationId && before.command === record.command
            && before.claudeConfigDir === record.claudeConfigDir && before.otherWords === record.otherWords) return
        try {
            writeBotSession(home, record)
        } catch (error) {
            console.warn(`[bots] could not keep ${session.bot}'s conversation:`, error)
        }
    }

    async sendToCurrentLead(bot: string, sessionId: string, send: (checkBinding: () => void) => Promise<boolean>): Promise<boolean> {
        const checkBinding = (): void => {
            if (!this.exists(bot) || this.sessionOf(bot)?.id !== sessionId || this.deps.exited(sessionId)) {
                throw new CronChangedError()
            }
        }
        checkBinding()
        return this.onLane(bot, () => send(checkBinding))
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
            return this.wakeNow(bot, prompt.trim(), why, origin, { ...guard, requireForeground: why === 'webhook' || 'not-shell' }, WAKE_RECHECKS)
        })
    }

    private async wakeNow(bot: string, prompt: string, why: BotWakeWhy, origin: { client: string; caller?: string }, guard: BotTypeGuard, rechecks: number): Promise<BotWakeResult> {
        console.log(`[bots] wake ${bot} (${why}, ${origin.client})`)
        this.deps.endWaiting?.(bot)
        this.releaseStrayOf(bot)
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
                ...(submitted ? {} : { note: 'The prompt was typed, but it was not seen to be submitted. Look at the input box there.' })
            }
        }
        const started = await this.startSession(bot, prompt, origin, guard)
        if (started === 'recheck') {
            if (rechecks > 0) return this.wakeNow(bot, prompt, why, origin, guard, rechecks - 1)
            throw new ControlApiError(409, 'busy', `${bot} kept getting a session while this wake waited. Try again.`)
        }
        const { opened, resumed } = started
        if (opened.promptRefused) {
            const { status, code, message, written } = opened.promptRefused
            const fate = written ? 'its first message may already be in it — look there before sending it again' : 'its first message was not sent'
            throw new ControlApiError(status, code, `${message} The session ${opened.sessionId} was opened for ${bot}; ${fate}.`, { sessionId: opened.sessionId, ...(written === undefined ? {} : { written }) })
        }
        return {
            status: resumed ? 'resumed' : 'opened',
            sessionId: opened.sessionId,
            promptSent: opened.promptSent,
            ...(opened.note ? { note: opened.note } : {})
        }
    }

    /**
     * The bot's session, opened when it has none — its sidebar row, `POST /v1/bots/:name/open`. Nothing is typed:
     * a resumed conversation goes on as it was; a new one (bot.json's command) owes the preamble to the first
     * message the Chat sends. On the bot's lane, so two opens, or an open and a wake, make one session.
     */
    async open(name: unknown, origin: { client: string; caller?: string }): Promise<BotOpenResult> {
        const bot = this.requireBot(name)
        return this.onLane(bot, () => this.openNow(bot, origin, WAKE_RECHECKS))
    }

    private async openNow(bot: string, origin: { client: string; caller?: string }, rechecks: number): Promise<BotOpenResult> {
        console.log(`[bots] open ${bot} (${origin.client})`)
        this.deps.endWaiting?.(bot)
        this.releaseStrayOf(bot)
        let live = this.sessionOf(bot)
        if (live && this.deps.exited(live.id)) {
            console.log(`[bots] ${bot}'s session ${live.id} has exited — closing it to open a new one`)
            this.deps.close(live.id)
            live = this.sessionOf(bot)
        }
        if (live) return { sessionId: live.id, status: 'live' }
        const started = await this.startSession(bot, null, origin, {})
        if (started === 'recheck') {
            if (rechecks > 0) return this.openNow(bot, origin, rechecks - 1)
            const found = this.sessionOf(bot)
            if (found) return { sessionId: found.id, status: 'live' }
            throw new ControlApiError(409, 'busy', `${bot} kept getting a session while this open waited. Try again.`)
        }
        return { sessionId: started.opened.sessionId, status: started.resumed ? 'resumed' : 'opened' }
    }

    /**
     * Opens a session in the bot's home: resuming `.climanager/session.json`'s conversation, or a new one on
     * bot.json's command — which owes the preamble to its first message, this prompt or a Chat message, whichever
     * is typed first. `prompt` null types nothing. A session whose terminal did not start is closed (409
     * not_started), so the next open or wake opens a new one.
     * 'recheck': a session for the bot appeared while the command was made — the caller looks again.
     */
    private async startSession(
        bot: string,
        prompt: string | null,
        origin: { client: string; caller?: string },
        guard: BotTypeGuard
    ): Promise<{ opened: BotOpened; resumed: boolean } | 'recheck'> {
        await this.deps.ensureWindow?.()
        const home = botHome(this.deps.root(), bot)
        const command = readBotCommand(home)
        const last = readBotSession(home)
        const resumable = Boolean(last && RESUMABLE_AGENTS.has(last.agent) && CONVERSATION_ID.test(last.conversationId))
        const base = last ? resumeBase(command, last.command, last.otherWords) : command
        const startCommand = resumable && last ? await this.deps.resumeCommand(last.agent as 'claude' | 'codex', last.conversationId, base, last.claudeConfigDir) : command
        if (this.sessionOf(bot)) return 'recheck'
        if (guard.stillWanted && !guard.stillWanted()) {
            throw new ControlApiError(409, 'superseded', 'A newer request replaced this one before a session was opened.')
        }
        const opened = await this.deps.open({
            path: realPlace(home),
            command: startCommand,
            name: bot,
            prompt: prompt ?? '',
            bot,
            ...(resumable ? {} : { preamble: true }),
            ...(resumable && last ? { conversation: { agent: last.agent as 'claude' | 'codex', id: last.conversationId, command: base, ...(last.claudeConfigDir ? { claudeConfigDir: last.claudeConfigDir } : {}) } } : {}),
            client: origin.client,
            ...(origin.caller ? { caller: origin.caller } : {}),
            guard
        })
        if (!opened.terminalStarted) {
            this.deps.close(opened.sessionId)
            throw new ControlApiError(409, 'not_started', `The session for ${bot} did not start its terminal, so it was closed. Open the bot again.`)
        }
        this.deps.sessionStarted?.(bot, opened.sessionId)
        return { opened, resumed: resumable }
    }
}

/** Whether two folders are the same place, links followed (a folder that cannot be read compares as written). */
export function samePlace(a: string, b: string): boolean {
    return a === b || realPlace(a) === realPlace(b)
}

export function realPlace(folder: string): string {
    try {
        return realpathSync.native(folder)
    } catch {
        return resolve(folder)
    }
}

export function resumeBase(command: string, lastProgram: string | undefined, otherWords = false): string {
    if (otherWords) return lastProgram ?? 'claude'
    if (!lastProgram || botCommandProgram(command) === lastProgram) return command
    return lastProgram
}
