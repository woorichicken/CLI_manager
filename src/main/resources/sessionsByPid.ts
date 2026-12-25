import type { Workspace } from '../../shared/types'
import type { TallySession } from './ResourceTally'

const READ_EVERY_MS = 60_000

export interface SessionsByPidDeps {
    /** Shell pid → session id, for the terminals of this Mac. */
    shells(): Map<number, string>
    /** The terminal host's shells, also those no view here took over (another Mac opened them, or the app just started). */
    hosted(): Promise<Array<{ id: string; pid: number; name?: string; from?: string }>>
    workspaces(): Workspace[]
    /** What a terminal that is no session here is called, such as a loop's; also without a terminal host. */
    nameOf?(id: string): string | undefined
    now?: () => number
}

/** Which session each shell is, by name and workspace. Reading the saved list parses the whole config: once a minute, and when a shell is new. */
export class SessionsByPid {
    private named = new Map<string, TallySession>()
    /** Terminals the saved list does not have: they are no reason to read it again. */
    private unlisted = new Set<string>()
    private hosted: Array<{ id: string; pid: number; name?: string; from?: string }> = []
    private readAt = -Infinity

    constructor(private readonly deps: SessionsByPidDeps) {}

    read(): Map<number, TallySession> {
        const shells = this.deps.shells()
        const now = (this.deps.now ?? Date.now)()
        if (now - this.readAt >= READ_EVERY_MS || [...shells.values()].some((id) => !this.named.has(id) && !this.unlisted.has(id))) {
            this.readAt = now
            // a session just ended can still be undone: its terminal runs on, its record is put away
            const running = new Set([...shells.values(), ...this.hosted.map(({ id }) => id)])
            const before = [...this.named].filter(([id]) => running.has(id))
            this.named = new Map([...before, ...this.deps.workspaces().flatMap((w) => (w.sessions ?? []).map((s) => [s.id, { id: s.id, name: s.name, workspace: w.name }] as const))])
            this.unlisted = new Set([...shells.values()].filter((id) => !this.named.has(id)))
            void this.deps.hosted().then((hosted) => { this.hosted = hosted }).catch(() => undefined)
        }
        const found = new Map<number, TallySession>()
        const told = new Map(this.hosted.map((shell) => [shell.id, shell]))
        const sessionOf = (id: string): TallySession => {
            const { name, from } = told.get(id) ?? {}
            return this.named.get(id) ?? { id, name: name || this.deps.nameOf?.(id) || `Terminal ${id.slice(0, 8)}`, workspace: from ? `opened from ${from}` : '' }
        }
        for (const { id, pid } of this.hosted) found.set(pid, sessionOf(id))
        for (const [pid, id] of shells) found.set(pid, sessionOf(id))
        return found
    }
}
