/** Longer than a restart or an update takes, and under the five minutes between two looks while no window shows. */
export const STOPPED_FOR_MS = 4 * 60_000

/** `stopped`: that Mac answered over ssh, and nothing listens where its app said it does — it did not quit, it went. */
export type AppLook = 'answers' | 'stopped' | 'unknown'

export interface StoppedMacsDeps {
    enabled(): boolean
    tell(mac: { id: string; name: string }, text: string): void
    takeBack(macId: string): void
    now?(): number
    stoppedForMs?: number
}

export function stoppedText(name: string): string {
    return `CLI Manager on ${name} stopped without being quit. The Mac itself answers. Open CLI Manager there again.`
}

/**
 * Says once in this Mac's Inbox that the app on another Mac went away, and takes it back when it answers again. A Mac
 * that cannot be reached is asleep, off or out of the network as often as not: the sidebar's «Can't reach» is all that
 * is said of it. Only for an app that answered since this one started — an old address file proves nothing.
 */
export class StoppedMacs {
    private readonly answered = new Set<string>()
    private readonly since = new Map<string, number>()
    private readonly told = new Set<string>()

    constructor(private readonly deps: StoppedMacsDeps) {}

    saw(mac: { id: string; name: string }, look: AppLook): void {
        const { id, name } = mac
        if (look === 'answers') {
            this.since.delete(id)
            // the first answer also takes back what an earlier run of this app said
            const mayBeTold = this.told.delete(id) || !this.answered.has(id)
            this.answered.add(id)
            if (mayBeTold) this.deps.takeBack(id)
            return
        }
        if (look === 'unknown' || !this.answered.has(id) || this.told.has(id)) return
        const now = (this.deps.now ?? Date.now)()
        const since = this.since.get(id)
        if (since === undefined) {
            this.since.set(id, now)
            return
        }
        if (now - since < (this.deps.stoppedForMs ?? STOPPED_FOR_MS) || !this.deps.enabled()) return
        this.told.add(id)
        this.deps.tell(mac, stoppedText(name))
    }

    /** That Mac is in the list no more. */
    forget(id: string): void {
        this.since.delete(id)
        this.told.delete(id)
        if (this.answered.delete(id)) this.deps.takeBack(id)
    }
}
