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
    /** It may still be closed there once it is quiet, and why. `sure` false: not even known to be Autocron's, told once a session. */
    notKept(sessionId: string, why: string, sure: boolean): void
}

interface NotKept {
    why: string
    /** It is a background session there, by what that Mac said. */
    sure: boolean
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
    /** Sessions said to be unsure about already. */
    private readonly doubted = new Set<string>()

    constructor(private readonly deps: HostSessionKeeperDeps, private readonly now: () => number = Date.now) {}

    written(sessionId: string): Promise<void> {
        const running = this.asking.get(sessionId)
        if (running) return running
        const host = (this.settled.get(sessionId) ?? 0) > this.now() ? null : this.deps.hostOf(sessionId)
        if (!host) return Promise.resolve()
        const asking = this.keep(sessionId, host)
            .catch((error): NotKept => ({ why: error instanceof Error ? error.message : String(error), sure: host.hidden }))
            .then((failed) => {
                if (!failed || (!failed.sure && this.doubted.has(sessionId))) return
                if (!failed.sure) this.doubted.add(sessionId)
                this.deps.notKept(sessionId, failed.why, failed.sure)
            })
            .finally(() => this.asking.delete(sessionId))
        this.asking.set(sessionId, asking)
        return asking
    }

    /** Null when nothing there closes it; else why that is not known. */
    private async keep(sessionId: string, { macId, name, hidden }: HostOfSession): Promise<NotKept | null> {
        const failed = (why: string, sure = hidden): NotKept => ({ why, sure })
        if (macId === null) return failed(`${name} has not answered yet.`)
        const answer = await this.deps.read(macId, '/v1/crons')
        if (!answer.ok) return failed(answer.message)
        const { crons, runs } = record(answer.body)
        if (!Array.isArray(crons) || !Array.isArray(runs)) return failed(`${name} answered something that is not its jobs.`)
        const background = new Set(list(crons).filter((cron) => cron.mode === 'new').map((cron) => cron.id))
        const isIts = (entry: Record<string, unknown>): boolean => entry.sessionId === sessionId && entry.closedAt === undefined && background.has(entry.cronId)
        let run = list(runs).find(isIts)
        if (!run && hidden) {
            // that list holds the newest runs of all jobs together; each job's own holds the rest
            let unread: string | null = null
            for (const cronId of background) {
                const its = await this.deps.read(macId, `/v1/crons/${encodeURIComponent(String(cronId))}/runs`)
                if (!its.ok) {
                    unread = its.message
                    if (its.why === 'refused') continue
                    // it stopped answering: the other jobs would each wait as long
                    break
                }
                run = list(record(its.body).runs).find(isIts)
                if (run) break
            }
            if (!run) return failed(unread ?? `${name} lists no run for it.`)
        }
        if (!run) {
            this.settled.set(sessionId, this.now() + NOT_A_RUN_FOR_MS)
            return null
        }
        const opened = await this.deps.ask(macId, { method: 'POST', path: `/v1/crons/${encodeURIComponent(String(run.cronId))}/open`, body: { runId: run.id } })
        if (!opened.ok) return failed(opened.message, true)
        this.settled.set(sessionId, Infinity)
        this.deps.kept(sessionId)
        return null
    }
}
