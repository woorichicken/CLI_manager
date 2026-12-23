import type { ConversationTurn } from '../shared/conversation'
import type { ApiInputEntry } from './ApiInputLog'

/** After a new message shows: the host notes who sent it once its Enter is confirmed, which can take ten seconds. */
export const HOST_READ_AFTER_MS = [0, 2_000, 6_000, 15_000] as const
export const HOST_RETRY_MS = 30_000

export interface HostApiInputsDeps {
    /** The Mac this session's terminal runs on, when it is another one that runs CLI Manager. */
    hostOf(sessionId: string): string | undefined
    /** What that Mac's API typed into the session; null when it did not answer. */
    read(target: string, sessionId: string): Promise<ApiInputEntry[] | null>
    onChange(sessionId: string): void
    now?(): number
}

interface HostRead {
    target: string
    entries: ApiInputEntry[]
    newest: string | null
    step: number
    failedAt: number | null
    reading: boolean
    timer: NodeJS.Timeout | null
}

/**
 * Who sent the messages of a session that runs on another Mac. That Mac's API typed them, so only its ApiInputLog knows;
 * without it every message there reads as the person's. Asked for while its Chat is being read, never on a timer of its own.
 */
export class HostApiInputs {
    private readonly reads = new Map<string, HostRead>()

    constructor(private readonly deps: HostApiInputsDeps) {}

    entriesFor(sessionId: string, turns: readonly ConversationTurn[]): readonly ApiInputEntry[] {
        const target = this.deps.hostOf(sessionId)
        const known = this.reads.get(sessionId)
        if (!target) {
            if (known) this.forget(sessionId)
            return []
        }
        const newest = turns.findLast((turn) => turn.role === 'user' && turn.ts !== null)?.ts ?? null
        if (!known || known.target !== target) {
            this.forget(sessionId)
            const read: HostRead = { target, entries: [], newest, step: 0, failedAt: null, reading: false, timer: null }
            this.reads.set(sessionId, read)
            this.schedule(sessionId, read)
            return read.entries
        }
        const retry = known.failedAt !== null && !known.timer && !known.reading && this.now() - known.failedAt >= HOST_RETRY_MS
        if (known.newest !== newest || retry) {
            known.newest = newest
            known.step = 0
            this.schedule(sessionId, known)
        }
        return known.entries
    }

    forget(sessionId: string): void {
        const read = this.reads.get(sessionId)
        if (read?.timer) clearTimeout(read.timer)
        this.reads.delete(sessionId)
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private schedule(sessionId: string, read: HostRead): void {
        if (read.timer) clearTimeout(read.timer)
        read.timer = null
        if (read.reading || read.step >= HOST_READ_AFTER_MS.length) return
        const wait = HOST_READ_AFTER_MS[read.step] - (HOST_READ_AFTER_MS[read.step - 1] ?? 0)
        read.timer = setTimeout(() => void this.look(sessionId, read), wait)
        read.timer.unref?.()
    }

    private async look(sessionId: string, read: HostRead): Promise<void> {
        read.timer = null
        read.reading = true
        const newest = read.newest
        const entries = await this.deps.read(read.target, sessionId).catch(() => null)
        read.reading = false
        if (this.reads.get(sessionId) !== read) return
        read.failedAt = entries ? null : this.now()
        if (read.newest === newest) read.step += 1
        this.schedule(sessionId, read)
        if (!entries || JSON.stringify(entries) === JSON.stringify(read.entries)) return
        read.entries = entries
        this.deps.onChange(sessionId)
    }
}
