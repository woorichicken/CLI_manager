import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import type { ConversationAgent } from '../shared/conversation'
import { commandAgent, decideAgentCommand, type AliasResolver } from '../shared/agentCommand'
import { shQuote } from '../shared/remoteSession'
import type { AgentEvent } from '../shared/types'

/**
 * How each agent takes a first prompt with its start command, from a file. Claude Code 2.1.353 and 2.1.356 stay
 * interactive with a redirected stdin and submit it as the first message (measured 2026-12-23, not in its docs;
 * docs/verification/first-prompt.md has the check).
 */
const INPUT_FORMS: Partial<Record<ConversationAgent, (quotedFile: string) => string>> = {
    claude: (file) => ` < ${file}`
}

/** What `/v1/health` lists, so a caller knows before it opens a session who sends the prompt. */
export const FIRST_PROMPT_FEATURES = Object.keys(INPUT_FORMS).map((agent) => `first-prompt-in-command:${agent}`)

/** Given with the command, `/…` and `!…` reach the agent as plain words; typed, they are its commands. */
const AGENT_COMMAND = /^\s*[/!]/
const POSIX_SHELL = /^-?(?:zsh|bash|sh|dash|ksh)$/

/** The agent that takes `prompt` with `command`, or null when the app does not read the whole command. */
export function firstPromptAgent(command: string | undefined, prompt: string, resolveAlias?: AliasResolver): ConversationAgent | null {
    const agent = commandAgent(command, resolveAlias)
    if (!agent || !INPUT_FORMS[agent] || AGENT_COMMAND.test(prompt)) return null
    const decision = decideAgentCommand(command, agent, resolveAlias)
    return decision.confident && !decision.stripped ? agent : null
}

export class FirstPromptFiles {
    constructor(private readonly dir: string) {}

    write(sessionId: string, text: string): string {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        chmodSync(this.dir, 0o700)
        const file = this.file(sessionId)
        rmSync(file, { force: true })
        writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
        return file
    }

    remove(sessionId: string): void {
        try {
            rmSync(this.file(sessionId), { force: true })
        } catch (error) {
            console.warn('[first-prompt] file not removed:', error)
        }
    }

    /** App start: nothing waits for a file of the last run. */
    clear(): void {
        try {
            for (const name of readdirSync(this.dir)) rmSync(path.join(this.dir, name), { force: true })
        } catch { /* no folder yet */ }
    }

    private file(sessionId: string): string {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(sessionId)) throw new Error('Not a session id.')
        return path.join(this.dir, `${sessionId}.txt`)
    }
}

export interface ClaudeRegistryEntry { sessionId?: string; status?: string; promptedAt?: number }

/** `<config>/sessions/<pid>.json`: Claude Code writes it once its startup questions are answered. */
export function readClaudeRegistry(configDir: string, pid: number): ClaudeRegistryEntry | null {
    try {
        return JSON.parse(readFileSync(path.join(configDir, 'sessions', `${pid}.json`), 'utf8')) as ClaudeRegistryEntry
    } catch {
        return null
    }
}

export function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

export interface AgentStartDeps {
    files: FirstPromptFiles
    /** the terminal's shell, by name */
    shellName: (sessionId: string) => Promise<string | null>
    front: (sessionId: string) => Promise<{ kind: string; pid?: number }>
    registry: (pid: number) => ClaudeRegistryEntry | null
    /** the conversation the session has stored */
    conversationId: (sessionId: string) => string | undefined
    /** the linked conversation holds words of the person's written at or after `since` */
    spokeSince: (sessionId: string, since: number) => boolean
    screen: {
        flush(sessionId: string): Promise<boolean | void>
        showsAwaitingInput(sessionId: string): boolean
        showsBusy(sessionId: string): boolean
        showsUnusedInputBox(sessionId: string): boolean
        lastOutputAt(sessionId: string): number
    }
    hasTerminal: (sessionId: string) => boolean
    isAlive: (pid: number) => boolean
}

/**
 * `declined`: not handed over, type it. `ended`: the agent went before taking it. Those two are certain. After the others
 * it may still go in: `question` once that is answered, `late` when nothing was seen, `ignored` from an agent that sits
 * ready without it.
 */
export type FirstPromptOutcome = 'taken' | 'declined' | 'question' | 'late' | 'ended' | 'ignored'

interface Handover {
    agent: ConversationAgent
    text: string
    wanted: () => boolean
    state: 'offered' | 'taking' | 'handed' | 'declined'
    handedAt: number
    /** the agent's process, once seen */
    agentPid?: number
}

const LOOK_MS = 400
const PICKUP_TIMEOUT_MS = 10_000
const LANDING_TIMEOUT_MS = 60_000
const QUESTION_STANDS_MS = 2_000
const UNTOUCHED_STANDS_MS = 20_000
const LATER_LOOK_MS = 2_000
/** An agent's own record may be stamped just before this clock reads the hand-over. */
const CLOCK_SLACK_MS = 1_000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * What the app knows of an agent's start without reading its screen: its hooks, then its own registry. The screen is
 * the last resort (decision 0003). Also carries a new session's first prompt from its caller to the start command
 * (decision 0033): held in memory, handed over once, never part of a stored command.
 */
export class AgentStarts {
    private readonly handovers = new Map<string, Handover>()
    private readonly startedAt = new Map<string, number>()
    private readonly promptedAt = new Map<string, number>()

    constructor(private readonly deps: AgentStartDeps) {}

    noteEvent(event: AgentEvent): void {
        if (!event.cliSessionId) return
        if (event.kind === 'session-start') this.startedAt.set(event.cliSessionId, event.at)
        if (event.kind === 'turn-start') this.promptedAt.set(event.cliSessionId, event.at)
        if (event.kind === 'session-end') {
            this.startedAt.delete(event.cliSessionId)
            this.promptedAt.delete(event.cliSessionId)
        }
    }

    offer(sessionId: string, agent: ConversationAgent, prompt: string, wanted: () => boolean): void {
        const text = prompt.replace(/\0/g, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
        this.handovers.set(sessionId, { agent, text, wanted, state: 'offered', handedAt: 0 })
    }

    /** What to add to the session's start command as it is typed; '' when there is no prompt to give. Gives it once. */
    async take(sessionId: string): Promise<string> {
        const handover = this.handovers.get(sessionId)
        if (handover?.state !== 'offered') return ''
        handover.state = 'taking'
        try {
            const shell = await this.deps.shellName(sessionId)
            if (shell && POSIX_SHELL.test(shell) && handover.wanted()) {
                const file = this.deps.files.write(sessionId, handover.text)
                handover.handedAt = Date.now()
                handover.state = 'handed'
                return INPUT_FORMS[handover.agent]!(shQuote(file))
            }
        } catch (error) {
            console.warn('[first-prompt] could not be handed over; it is typed instead:', error)
        }
        handover.state = 'declined'
        return ''
    }

    async outcome(sessionId: string): Promise<{ kind: FirstPromptOutcome; handedAt: number }> {
        const handover = this.handovers.get(sessionId)
        return { kind: handover ? await this.outcomeOf(sessionId, handover) : 'declined', handedAt: handover?.handedAt ?? 0 }
    }

    private async outcomeOf(sessionId: string, handover: Handover): Promise<FirstPromptOutcome> {
        const offeredAt = Date.now()
        let questionSince = 0
        let untouchedSince = 0
        while (this.handovers.get(sessionId) === handover) {
            const terminal = this.deps.hasTerminal(sessionId)
            if (handover.state === 'offered' && (!terminal || !handover.wanted() || Date.now() - offeredAt > PICKUP_TIMEOUT_MS)) handover.state = 'declined'
            if (handover.state === 'declined') return this.finish(sessionId, 'declined')
            if (handover.state === 'handed') {
                const seen = await this.look(sessionId, handover)
                if (seen === 'taken' || seen === 'ended') return this.finish(sessionId, seen)
                questionSince = seen === 'question' ? questionSince || Date.now() : 0
                untouchedSince = seen === 'untouched' ? untouchedSince || Date.now() : 0
                if (questionSince && Date.now() - questionSince >= QUESTION_STANDS_MS) return 'question'
                if (untouchedSince && Date.now() - untouchedSince >= UNTOUCHED_STANDS_MS) return 'ignored'
                if (Date.now() - handover.handedAt >= LANDING_TIMEOUT_MS) return seen === 'unused' ? 'ignored' : 'late'
            }
            await sleep(LOOK_MS)
        }
        return 'ended'
    }

    /** After an outcome that leaves it open: resolves true once the agent took it, false when it no longer can. */
    async landed(sessionId: string): Promise<boolean> {
        const handover = this.handovers.get(sessionId)
        let lookedAt = -1
        while (handover && this.handovers.get(sessionId) === handover) {
            const changedAt = this.deps.screen.lastOutputAt(sessionId)
            if (changedAt !== lookedAt || handover.agentPid === undefined || !this.deps.isAlive(handover.agentPid)) {
                lookedAt = changedAt
                const seen = await this.look(sessionId, handover)
                if (seen === 'taken' || seen === 'ended') {
                    this.finish(sessionId, seen)
                    return seen === 'taken'
                }
            }
            await new Promise<void>((resolve) => { setTimeout(resolve, LATER_LOOK_MS).unref?.() })
        }
        return false
    }

    /** The agent says itself that it takes input. False also when it says nothing. */
    async ready(sessionId: string, since: number): Promise<boolean> {
        const { kind, pid } = await this.deps.front(sessionId)
        if (kind !== 'claude' || pid === undefined) return false
        const entry = this.deps.registry(pid)
        const id = entry?.sessionId ?? this.deps.conversationId(sessionId)
        if (id !== undefined && (this.startedAt.get(id) ?? 0) >= since) return entry?.status !== 'busy'
        return entry?.status === 'idle'
    }

    /** The agent runs with the file that holds its first prompt: it goes on without this app. */
    agentHasPrompt(sessionId: string): boolean {
        return this.handovers.get(sessionId)?.agentPid !== undefined
    }

    /** A first prompt was given and the agent has not taken it yet. */
    awaitsFirstPrompt(sessionId: string, maxWaitMs = Infinity): boolean {
        const offered = this.handovers.get(sessionId)
        return !!offered && (offered.state !== 'handed' || Date.now() - offered.handedAt < maxWaitMs)
    }

    forget(sessionId: string): void {
        if (this.handovers.delete(sessionId)) this.deps.files.remove(sessionId)
    }

    private finish<T>(sessionId: string, outcome: T): T {
        this.forget(sessionId)
        return outcome
    }

    private async look(sessionId: string, handover: Handover): Promise<'taken' | 'ended' | 'question' | 'untouched' | 'unused' | null> {
        const { kind, pid } = await this.deps.front(sessionId)
        const caughtUp = (await this.deps.screen.flush(sessionId)) !== false
        const running = kind === handover.agent
        if (running && pid !== undefined && handover.agentPid === undefined) {
            handover.agentPid = pid
            // the shell opened the file before it started the agent
            this.deps.files.remove(sessionId)
        }
        const since = handover.handedAt - CLOCK_SLACK_MS
        const entry = running && kind === 'claude' && pid !== undefined ? this.deps.registry(pid) : null
        const id = entry?.sessionId ?? this.deps.conversationId(sessionId)
        if (id !== undefined && (this.promptedAt.get(id) ?? 0) >= since) return 'taken'
        if (this.deps.spokeSince(sessionId, since)) return 'taken'
        // by its process, not by the shell in front: a suspended agent (Ctrl-Z) takes the prompt after `fg`
        if (handover.agentPid !== undefined && !this.deps.isAlive(handover.agentPid)) return 'ended'
        if ((entry?.promptedAt ?? 0) >= since) return 'taken'
        if (kind === 'shell' || kind === 'none' || kind === 'unknown') return null
        if (!caughtUp) return null
        if (this.deps.screen.showsAwaitingInput(sessionId)) return 'question'
        if (this.deps.screen.showsBusy(sessionId)) return 'taken'
        if (!running || !this.deps.screen.showsUnusedInputBox(sessionId)) return null
        return entry?.status === 'idle' ? 'untouched' : 'unused'
    }
}
