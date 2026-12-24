import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'

/** Where a session shown here runs, when that is another Mac's own terminal host. */
export interface HostOfSession {
    /** Null: that Mac has not said who it is, so it cannot be asked. */
    macId: string | null
    name: string
    /** This Mac last heard that it is hidden there. */
    hidden: boolean
}

export interface HostSessionKeeperDeps {
    hostOf(sessionId: string): HostOfSession | null
    read(macId: string, path: string): Promise<OwnerCallResult>
    ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult>
    /** That Mac no longer hides it. */
    kept(sessionId: string): void
    /** It may still be closed there once it is quiet, and why. */
    notKept(sessionId: string, why: string): void
}

/** A run is recorded there once its prompt is in, and hidden is heard here seconds later: «not a run» is asked again after this. */
const NOT_A_RUN_FOR_MS = 60_000

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : [])

/**
 * A person writes here into a session Autocron opened in the background on another Mac: that Mac is asked to bring it into
 * its lists, the way it is when one of its runs is opened from here, and Autocron there leaves it alone from then on. Its
 * run is looked up by the session, since only that Mac knows for sure that the session is a run's.
 */
export class HostSessionKeeper {
    /** Until when a session is not asked about again. */
    private readonly settled = new Map<string, number>()
    private readonly asking = new Map<string, Promise<void>>()

    constructor(private readonly deps: HostSessionKeeperDeps, private readonly now: () => number = Date.now) {}

    written(sessionId: string): Promise<void> {
        const running = this.asking.get(sessionId)
        if (running) return running
        const host = (this.settled.get(sessionId) ?? 0) > this.now() ? null : this.deps.hostOf(sessionId)
        if (!host) return Promise.resolve()
        const asking = this.keep(sessionId, host)
            .catch((error) => (error instanceof Error ? error.message : String(error)))
            .then((why) => {
                if (why !== null) this.deps.notKept(sessionId, why)
            })
            .finally(() => this.asking.delete(sessionId))
        this.asking.set(sessionId, asking)
        return asking
    }

    /** Null when nothing there closes it; else why that is not known. */
    private async keep(sessionId: string, { macId, name, hidden }: HostOfSession): Promise<string | null> {
        if (macId === null) return `${name} has not answered yet.`
        const answer = await this.deps.read(macId, '/v1/crons')
        if (!answer.ok) return answer.message
        const { crons, runs } = record(answer.body)
        if (!Array.isArray(crons) || !Array.isArray(runs)) return `${name} answered something that is not its jobs.`
        const background = new Set(list(crons).filter((cron) => cron.mode === 'new').map((cron) => cron.id))
        const run = list(runs).find((entry) => entry.sessionId === sessionId && entry.closedAt === undefined && background.has(entry.cronId))
        if (!run) {
            if (hidden) return `${name} lists no run for it.`
            this.settled.set(sessionId, this.now() + NOT_A_RUN_FOR_MS)
            return null
        }
        const opened = await this.deps.ask(macId, { method: 'POST', path: `/v1/crons/${encodeURIComponent(String(run.cronId))}/open`, body: { runId: run.id } })
        if (!opened.ok) return opened.message
        this.settled.set(sessionId, Infinity)
        this.deps.kept(sessionId)
        return null
    }
}
