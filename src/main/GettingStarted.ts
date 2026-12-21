/**
 * Getting started checklist (main side) and the "is claude / codex / agy installed" hint for the
 * built-in templates. The rules live in `shared/gettingStarted.ts`; this file reads the app's
 * real state and keeps the latched result in its own store key (`gettingStarted`) — not inside
 * `settings`, which the welcome screen and the Settings window write back whole from their copy.
 */
import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import {
    beginGettingStarted,
    gettingStartedVisible,
    isProjectFolder,
    latchGettingStarted,
    readGettingStartedState,
    skillInstallPaths,
    stepsOf,
    type AgentCli,
    type AgentCliStatus,
    type AgentCliStatuses,
    type GettingStartedState,
    type GettingStartedStep,
    type AiConnectStatus,
    type SkillInstallEnv,
    AGENT_CLIS,
    unknownAgentCliStatuses
} from '../shared/gettingStarted'
import type { Workspace } from '../shared/types'

export interface GettingStartedDeps {
    load(): unknown
    save(state: GettingStartedState): void
    workspaces(): Workspace[]
    /** sessions whose terminal runs Claude Code or Codex in the foreground; null when unknown */
    foregroundAgents(): Promise<Map<string, AgentCli> | null>
    /**
     * Whether an agent was started anywhere (a session the app tied to claude/codex when its command
     * was entered). Until then the process list is not read: one `ps` of every process is ~0.15 s.
     */
    agentStarted(): boolean
    /** whether a session's linked conversation has a message from the person; undefined when unknown */
    hasConversation(sessionId: string): boolean | undefined
    /** whether the AI Control API server is actually listening (not just switched on in Settings) */
    controlApiRunning(): boolean
    /** whether the `climanager-session` skill folder exists for Claude Code, Codex or the shared agents folder */
    skillInstalled(): boolean
    now?(): number
}

/** Real check for `GettingStartedDeps.skillInstalled`: a skill folder (a symlink to one counts) in any agent's skills dir. */
export function isSkillInstalled(
    home: string = homedir(),
    exists: (path: string) => boolean = existsSync,
    env: SkillInstallEnv = process.env
): boolean {
    return skillInstallPaths(home, env).some((path) => exists(path))
}

export class GettingStarted {
    constructor(private readonly deps: GettingStartedDeps) {}

    get(): GettingStartedState | null {
        return readGettingStartedState(this.deps.load())
    }

    /**
     * The welcome screen was accepted: show the card (again), keeping steps already done — and
     * look at once, so a replay does not draw a card the first check then takes away.
     */
    async begin(): Promise<GettingStartedState | null> {
        const previous = this.get()
        this.deps.save(beginGettingStarted(previous, this.deps.now?.() ?? Date.now()))
        const checked = await this.check()
        if (!previous) return checked
        // A replay: what that first look finds is already done too. Without this a person who had set up the
        // API and the skill before the fourth step existed gets 3 «already done» + the step latched by the
        // look itself, which is neither «all done» (no card) nor a step to do.
        const stored = this.get()
        if (!stored) return checked
        const found = stepsOf(stored).filter((step) => stored.done[step] && !stored.alreadyDone.includes(step))
        if (found.length === 0) return checked
        const next = { ...stored, alreadyDone: stepsOf(stored).filter((step) => stored.alreadyDone.includes(step) || found.includes(step)) }
        this.deps.save(next)
        return next
    }

    dismiss(): GettingStartedState | null {
        const state = this.get()
        if (!state || state.dismissed) return state
        const next = { ...state, dismissed: true }
        this.deps.save(next)
        return next
    }

    /**
     * Looks at the app as it is now and latches what it finds. Does nothing while the card is not
     * shown, and skips a step already done — so a finished or closed checklist costs no `ps` and no read.
     */
    async check(): Promise<GettingStartedState | null> {
        const state = this.get()
        if (!gettingStartedVisible(state)) return state
        // one flag and a handful of existsSync checks: runs on every 3-second tick while `done.ai` is not yet latched (even when an earlier step is current)
        const aiStep = stepsOf(state).includes('ai') && !state.done.ai
        const ai: AiConnectStatus | undefined = aiStep
            ? { apiOn: this.deps.controlApiRunning(), skillFound: this.deps.skillInstalled() }
            : undefined
        const workspaces = this.deps.workspaces()
        const seen: Partial<Record<GettingStartedStep, boolean>> = {}
        if (!state.done.folder) seen.folder = workspaces.some(isProjectFolder)
        if (!state.done.chat) {
            seen.chat = workspaces.some((workspace) => (workspace.sessions ?? []).some((session) =>
                !!session.cliSessionId && this.deps.hasConversation(session.id) === true))
        }
        if (!state.done.agent) {
            // a conversation with a first message is proof the agent ran, even if it has since exited
            if (seen.chat) seen.agent = true
            else if (this.deps.agentStarted()) {
                const running = await this.deps.foregroundAgents()
                seen.agent = !!running && running.size > 0
            }
        }
        if (ai) seen.ai = ai.apiOn && ai.skillFound
        const next = latchGettingStarted(state, seen)
        if (next !== state) this.deps.save(next)
        // `ai` is a live reading for the card, not part of the stored state
        return ai && !next.done.ai ? { ...next, ai } : next
    }
}

export type ShellRunner = (shell: string, args: string[], timeoutMs: number) => Promise<string>

const CLI_CHECK_TIMEOUT_MS = 6_000
const CLI_CACHE_MS = 60_000

const OUTPUT_LIMIT = 64 * 1024

// stdin is closed: an rc file that reads input (a prompt, `read`) gets EOF instead of waiting for the kill
const runShell: ShellRunner = (shell, args, timeoutMs) => new Promise((resolve, reject) => {
    const child = spawn(shell, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('shell check timed out'))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { if (out.length < OUTPUT_LIMIT) out += chunk.toString() })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', () => { clearTimeout(timer); resolve(out) })
})

/** The marker line keeps whatever a profile prints (banners, `instant prompt`) out of the answer. */
const PROBE = (name: AgentCli): string => `command -v ${name} >/dev/null 2>&1 && echo CLIM_FOUND_${name} || echo CLIM_MISSING_${name}`

function parseProbe(output: string, names: AgentCli[]): Partial<AgentCliStatuses> {
    const result: Partial<AgentCliStatuses> = {}
    for (const name of names) {
        if (output.includes(`CLIM_FOUND_${name}`)) result[name] = 'installed'
        else if (output.includes(`CLIM_MISSING_${name}`)) result[name] = 'missing'
    }
    return result
}

/**
 * Whether `claude`, `codex`, `agy` and `opencode` can be started from a terminal in this app. A non-interactive
 * login shell skips `.zshrc`, where PATH for these tools is often set, while the app's terminals
 * are interactive — so a "missing" from the login shell is asked again in an interactive one
 * before it counts. A check that times out or fails stays 'unknown' (drawn as normal, never dim).
 */
export async function checkAgentClis(shell: string, run: ShellRunner = runShell): Promise<AgentCliStatuses> {
    const names: AgentCli[] = [...AGENT_CLIS]
    const statuses = unknownAgentCliStatuses()
    const script = names.map(PROBE).join('; ')
    try {
        Object.assign(statuses, parseProbe(await run(shell, ['-l', '-c', script], CLI_CHECK_TIMEOUT_MS), names))
    } catch { /* stays unknown */ }
    const recheck = names.filter((name) => statuses[name] !== 'installed')
    if (recheck.length > 0) {
        try {
            const second = parseProbe(await run(shell, ['-i', '-l', '-c', recheck.map(PROBE).join('; ')], CLI_CHECK_TIMEOUT_MS), recheck)
            for (const name of recheck) {
                const found = second[name]
                // missing only when both shells said so; an interactive shell that failed leaves it unknown
                statuses[name] = found === 'installed' ? 'installed' : found === 'missing' && statuses[name] === 'missing' ? 'missing' : 'unknown'
            }
        } catch {
            for (const name of recheck) statuses[name] = 'unknown'
        }
    }
    return statuses
}

/** `claude=missing,codex=installed,agy=installed` — the test-mode stand-in for the shell check. */
export function parseAgentCliFake(value: string): AgentCliStatuses {
    const statuses = unknownAgentCliStatuses()
    for (const pair of value.split(',')) {
        const [name, status] = pair.split('=').map((part) => part.trim())
        if ((AGENT_CLIS as readonly string[]).includes(name) && (status === 'installed' || status === 'missing' || status === 'unknown')) {
            statuses[name as AgentCli] = status as AgentCliStatus
        }
    }
    return statuses
}

/** One check at a time, remembered for a minute — the "+" menu asks each time it opens. */
export class AgentCliChecker {
    private cached: { at: number; value: AgentCliStatuses } | null = null
    private pending: Promise<AgentCliStatuses> | null = null

    constructor(private readonly check: () => Promise<AgentCliStatuses>, private readonly now: () => number = Date.now) {}

    get(): Promise<AgentCliStatuses> {
        if (this.cached && this.now() - this.cached.at < CLI_CACHE_MS) return Promise.resolve(this.cached.value)
        if (!this.pending) {
            this.pending = this.check()
                .then((value) => {
                    this.cached = { at: this.now(), value }
                    return value
                })
                .catch(() => unknownAgentCliStatuses())
                .finally(() => { this.pending = null })
        }
        return this.pending
    }
}
