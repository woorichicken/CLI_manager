import type { LoopProject, LoopSession } from '../shared/types'
import type { LoopManager } from './LoopManager'

const SHELL_READY_MS = 15_000
const SHELL_QUIET_MS = 500
const POLL_MS = 150
/** An agent at work takes one Ctrl-C to stop and two more to leave. */
const INTERRUPTS = 5
const INTERRUPT_GAP_MS = 400
/** After the last Ctrl-C: an agent with work to put away leaves late, and then nothing would start it again. */
const LEAVING_MS = 8_000
const CTRL_C = '\x03'

export type LoopLaunchRefusal = 'unknown_loop' | 'loop_running' | 'loop_starting' | 'loop_not_ending' | 'loop_not_started'

export class LoopLaunchError extends Error {
    constructor(readonly code: LoopLaunchRefusal, message: string) {
        super(message)
    }
}

export interface LoopLauncherDeps {
    loops: Pick<LoopManager, 'getState' | 'promote' | 'openTerminal' | 'relaunch' | 'remove'>
    /** Whether its shell runs: false also for one that exited, whose terminal is still there. */
    alive(terminalId: string): boolean
    /** Starts its shell though no window shows it; true when it took over one the terminal daemon had kept. */
    startTerminal(terminalId: string, cwd: string): Promise<boolean>
    /** Runs `work` when nothing else types into that terminal, and lets nothing in meanwhile. */
    alone<T>(terminalId: string, work: () => Promise<T>): Promise<T>
    /** What is in front of the shell: null for the shell alone, 'unknown' when it cannot be told. */
    foreground(terminalId: string): Promise<string | null>
    /** When it last printed something (ms), 0 for never. */
    lastOutputAt(terminalId: string): number
    /** Why the terminal took nothing, or null. */
    write(terminalId: string, data: string): Promise<string | null> | string | null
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
    private readonly problems = new Map<string, { text: string; at: number }>()
    /** The start whose first prompt is still to be typed, by terminal. */
    private readonly prompting = new Map<string, object>()

    constructor(private readonly deps: LoopLauncherDeps) {}

    problem(projectId: string): string | null {
        const problem = this.problems.get(projectId)
        if (!problem) return null
        // it turns: whatever stopped it, someone has seen to it
        return (this.sessionOf(projectId)?.lastLoopAt ?? 0) > problem.at ? null : problem.text
    }

    /** Started again or removed, here or on the page: what went wrong before, and a prompt still to come, are of no use. */
    forget(terminalId: string): void {
        this.prompting.delete(terminalId)
        const session = this.deps.loops.getState().sessions.find((entry) => entry.terminalId === terminalId)
        if (session) this.setProblem(session.loopProjectId, null)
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
        const removed = (): LoopLaunchError => new LoopLaunchError('unknown_loop', `"${project.name}" was removed meanwhile.`)
        try {
            const session = this.deps.loops.openTerminal(projectId)!
            await this.deps.alone(session.terminalId, async () => {
                // removed while it waited its turn: a shell started now would be nobody's
                if (!this.sessionOf(projectId)) throw removed()
                await this.freeShell(project, session, options.restart === true)
                // from here on a job that asked while the agent was leaving is refused: relaunch ends its turn to type
                const command = this.deps.loops.relaunch(session.id)
                if (!command) throw removed()
                await this.type(session.terminalId, `${command}\r`)
            })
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
        // of the shell before, when it exited in this run: it says nothing of the new one
        const lastOfBefore = this.deps.alive(terminalId) ? 0 : this.deps.lastOutputAt(terminalId)
        const fresh = !this.deps.alive(terminalId) && !(await this.deps.startTerminal(terminalId, project.path))
        if (!fresh && (await this.deps.foreground(terminalId)) !== null) {
            if (!endAgent) throw new LoopLaunchError('loop_running', `"${project.name}" is running. Restart it to begin again.`)
            for (let i = 0; i < INTERRUPTS && (await this.deps.foreground(terminalId)) !== null; i++) {
                await this.type(terminalId, CTRL_C)
                await this.sleep(INTERRUPT_GAP_MS)
            }
            const leaving = this.now() + LEAVING_MS
            while (this.now() < leaving && (await this.deps.foreground(terminalId)) !== null) await this.sleep(POLL_MS)
            if ((await this.deps.foreground(terminalId)) !== null) throw new LoopLaunchError('loop_not_ending', `What runs in "${project.name}" did not end, so nothing was typed. End it in its terminal.`)
        }
        // half a command left at the prompt would become the start of this one
        if (!fresh) await this.type(terminalId, CTRL_C)
        const deadline = this.now() + SHELL_READY_MS
        while (this.now() < deadline) {
            if (!this.deps.alive(terminalId)) break
            const last = this.deps.lastOutputAt(terminalId)
            // a new shell has read its profile once it printed a prompt; an old one prints one after the Ctrl-C
            if (last > lastOfBefore && this.now() - last >= SHELL_QUIET_MS && (await this.deps.foreground(terminalId)) === null) return
            await this.sleep(POLL_MS)
        }
        throw new LoopLaunchError('loop_not_started', `The shell of "${project.name}" was not ready, so nothing was typed.`)
    }

    private async type(terminalId: string, data: string): Promise<void> {
        const refused = await this.deps.write(terminalId, data)
        if (refused) throw new LoopLaunchError('loop_not_started', refused)
    }

    private async firstPrompt(projectId: string, terminalId: string, prompt: string): Promise<void> {
        const turn = {}
        this.prompting.set(terminalId, turn)
        const problem = await this.deps.typePrompt(terminalId, prompt).catch((error) => `The prompt was not typed: ${error instanceof Error ? error.message : String(error)}`)
        if (this.prompting.get(terminalId) !== turn) return
        this.prompting.delete(terminalId)
        this.setProblem(projectId, problem)
    }

    private setProblem(projectId: string, problem: string | null): void {
        if ((this.problems.get(projectId)?.text ?? null) === problem) return
        if (problem) this.problems.set(projectId, { text: problem, at: this.now() })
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
