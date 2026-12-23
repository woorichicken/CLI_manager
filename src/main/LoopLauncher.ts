import type { LoopProject, LoopSession } from '../shared/types'
import type { LoopManager } from './LoopManager'

const SHELL_READY_MS = 15_000
const SHELL_QUIET_MS = 500
const POLL_MS = 150
/** An agent at work takes one Ctrl-C to stop and two more to leave. */
const INTERRUPTS = 5
const INTERRUPT_GAP_MS = 400
const CTRL_C = '\x03'

export type LoopLaunchRefusal = 'unknown_loop' | 'loop_running' | 'loop_starting' | 'loop_not_ending' | 'loop_not_started'

export class LoopLaunchError extends Error {
    constructor(readonly code: LoopLaunchRefusal, message: string) {
        super(message)
    }
}

export interface LoopLauncherDeps {
    loops: Pick<LoopManager, 'getState' | 'promote' | 'openTerminal' | 'relaunch' | 'remove'>
    hasTerminal(terminalId: string): boolean
    /** Starts its shell though no window shows it. */
    startTerminal(terminalId: string, cwd: string): Promise<void>
    /** What is in front of the shell: null for the shell alone, 'unknown' when it cannot be told. */
    foreground(terminalId: string): Promise<string | null>
    /** When it last printed something (ms), 0 for never. */
    lastOutputAt(terminalId: string): number
    write(terminalId: string, data: string): void
    end(terminalId: string): void
    /** Types the first prompt once the agent takes it; what went wrong, or null. */
    typePrompt(terminalId: string, prompt: string): Promise<string | null>
    /** A loop's `problem` changed. */
    changed(): void
    now?: () => number
    sleep?: (ms: number) => Promise<void>
}

/**
 * Makes, starts, restarts and removes loops with no Loop page open (decision 0034 slice 5): the page used to start a
 * loop's terminal, so a loop could only be begun by someone looking at it.
 */
export class LoopLauncher {
    private readonly starting = new Set<string>()
    private readonly problems = new Map<string, string>()

    constructor(private readonly deps: LoopLauncherDeps) {}

    problem(projectId: string): string | null {
        return this.problems.get(projectId) ?? null
    }

    async create(workspaceId: string, prompt?: string): Promise<LoopProject> {
        this.deps.loops.promote(workspaceId)
        const project = this.deps.loops.getState().projects.find((entry) => entry.sourceWorkspaceId === workspaceId)
        if (!project) throw new LoopLaunchError('unknown_loop', 'That workspace is not here any more.')
        await this.launch(project.id, { prompt })
        return project
    }

    /** `restart`: an agent that is running is ended first; without it a running loop is left alone. */
    async launch(projectId: string, options: { restart?: boolean; prompt?: string } = {}): Promise<void> {
        const project = this.deps.loops.getState().projects.find((entry) => entry.id === projectId)
        if (!project) throw new LoopLaunchError('unknown_loop', 'No such loop.')
        if (this.starting.has(projectId)) throw new LoopLaunchError('loop_starting', `"${project.name}" is already being started.`)
        this.starting.add(projectId)
        try {
            const session = this.deps.loops.openTerminal(projectId)!
            await this.freeShell(project, session, options.restart === true)
            const command = this.deps.loops.relaunch(session.id)
            if (!command) throw new LoopLaunchError('unknown_loop', `"${project.name}" was removed meanwhile.`)
            this.setProblem(projectId, null)
            this.deps.write(session.terminalId, `${command}\r`)
            if (options.prompt?.trim()) void this.firstPrompt(projectId, session.terminalId, options.prompt.trim())
        } finally {
            this.starting.delete(projectId)
        }
    }

    remove(projectId: string): void {
        const session = this.sessionOf(projectId)
        this.deps.loops.remove(projectId)
        this.problems.delete(projectId)
        // nobody could reach it any more
        if (session) this.deps.end(session.terminalId)
    }

    private sessionOf(projectId: string): LoopSession | undefined {
        return this.deps.loops.getState().sessions.find((entry) => entry.loopProjectId === projectId)
    }

    /** Leaves the loop's shell waiting for a command: started when it was not, and with no agent in front. */
    private async freeShell(project: LoopProject, session: LoopSession, endAgent: boolean): Promise<void> {
        const { terminalId } = session
        const fresh = !this.deps.hasTerminal(terminalId)
        if (fresh) await this.deps.startTerminal(terminalId, project.path)
        else if ((await this.deps.foreground(terminalId)) !== null) {
            if (!endAgent) throw new LoopLaunchError('loop_running', `"${project.name}" is running. Restart it to begin again.`)
            for (let i = 0; i < INTERRUPTS && (await this.deps.foreground(terminalId)) !== null; i++) {
                this.deps.write(terminalId, CTRL_C)
                await this.sleep(INTERRUPT_GAP_MS)
            }
            if ((await this.deps.foreground(terminalId)) !== null) throw new LoopLaunchError('loop_not_ending', `What runs in "${project.name}" did not end, so nothing was typed. End it in its terminal.`)
        }
        const deadline = this.now() + SHELL_READY_MS
        while (this.now() < deadline) {
            if (!this.deps.hasTerminal(terminalId)) break
            const last = this.deps.lastOutputAt(terminalId)
            // a new shell has read its profile once it printed a prompt
            if ((last > 0 || !fresh) && this.now() - last >= SHELL_QUIET_MS && (await this.deps.foreground(terminalId)) === null) return
            await this.sleep(POLL_MS)
        }
        throw new LoopLaunchError('loop_not_started', `The shell of "${project.name}" was not ready, so nothing was typed.`)
    }

    private async firstPrompt(projectId: string, terminalId: string, prompt: string): Promise<void> {
        const problem = await this.deps.typePrompt(terminalId, prompt).catch((error) => `The prompt was not typed: ${error instanceof Error ? error.message : String(error)}`)
        if (this.sessionOf(projectId)?.terminalId === terminalId) this.setProblem(projectId, problem)
    }

    private setProblem(projectId: string, problem: string | null): void {
        if (this.problem(projectId) === problem) return
        if (problem) this.problems.set(projectId, problem)
        else this.problems.delete(projectId)
        this.deps.changed()
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private sleep(ms: number): Promise<void> {
        return this.deps.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms))
    }
}
