import type { Notice, NoticeWaitReason } from '../shared/types'
import type { NoticeAttempt, NoticeRetry } from './ConversationService'
import { dayKey, noticeActive, noticeLine, releaseLine, targetMatches, typedFromHere, wasReached, type NoticeMac, type NoticeSessionInfo, type NoticeStore } from './NoticeStore'

/** How often the delivery looks again while something is still to type. */
export const NOTICE_TICK_MS = 3000
/**
 * Quiet the screen must be before a line is typed — the first-prompt rule (AI Control API invariant 4: two seconds
 * quiet), so a line never lands while the agent is still drawing.
 */
export const NOTICE_QUIET_MS = 2000
/**
 * Sessions begun at the same time: with dozens at once the app runs too late to see whether each line went in. More can
 * be under way: see the two below.
 */
export const NOTICE_LANES = 4
/** One that takes longer than this no longer keeps another from starting. */
const NOTICE_LONG_MS = 15_000
/** So near the end of the day all go at once, one pass after another: a notice may be over before its turn. */
const NOTICE_DAY_ENDS_MS = 300_000

export interface NoticeDeliveryDeps {
    store: NoticeStore
    sessions(): NoticeSessionInfo[]
    /** The other Macs, which type into their own sessions (decision 0034). */
    macs?(): NoticeMac[]
    /** ConversationService.deliverNotice */
    attempt(sessionId: string, text: string, quietMs: number, allowedBeforeWrite?: () => boolean): Promise<NoticeAttempt>
    /** A line went into a session (the Chat marks it as a notice). */
    onTyped?(sessionId: string, text: string, at: number, notice: Notice): void
    /** The app is quitting: what is being typed ends, nothing new begins. */
    holding?(): boolean
    tickMs?: number
    quietMs?: number
    now?: () => Date
}

interface Job {
    notice: Notice
    sessionId: string
    kind: 'notice' | 'release'
}

/**
 * Types session notices (decision 0025): each active notice once into each target agent session, and a released
 * notice's line into the sessions the person chose. Runs on its own timer only while something is still to type —
 * a session that is working, asking or holding a draft is tried again on the next tick. One line per session per tick,
 * a few sessions at a time: when one is done the next is chosen, from the sessions and notices as they are then.
 */
export class NoticeDelivery {
    private timer: NodeJS.Timeout | null = null
    private stopped = false
    /** Session → what is being typed into it, and since when (`performance.now()`). */
    private readonly going = new Map<string, { notice: string; runsOn?: string; since: number; done: Promise<void> }>()
    /** Session → the turn it was last taken in: once a turn, and the longest not taken first, or slow refusals would keep the rest out. */
    private readonly taken = new Map<string, number>()
    /** One a tick. */
    private turn = 1
    private looking: NodeJS.Immediate | null = null
    /** A pass of the day's end is going on. */
    private passing = false
    /** Lines that went in. */
    private typed = 0
    private readonly drafts = new Map<string, { id: string; line: string; leftAt: number; retry: NoticeRetry }>()

    constructor(private readonly deps: NoticeDeliveryDeps) {}

    /**
     * A notice changed: look now, and keep looking while one is in effect or a release line waits. While a notice
     * lasts the timer runs even with nothing to type — a session opened later, or one whose agent starts later,
     * is a target too, and no event says so. A look with nothing to type reads the store and nothing else.
     */
    poke(): void {
        if (this.stopped) return
        if (!this.live()) {
            this.drafts.clear()
            this.taken.clear()
            this.clearTimer()
            return
        }
        if (this.dayEnds()) {
            this.clearTimer()
            this.schedule(0)
            return
        }
        if (!this.timer) this.schedule()
        // while one is going on this may be its own note: the busy sessions wait for the tick
        if (!this.going.size) this.turn++
        this.look()
    }

    stop(): void {
        this.stopped = true
        this.drafts.clear()
        this.clearTimer()
    }

    /** This notice is being typed into a session of the Mac known by `targets`, and the session is not noted yet. */
    typing(noticeId: string, targets: string[]): boolean {
        const notice = this.deps.store.get(noticeId)
        return !!notice && [...this.going].some(([sessionId, one]) => one.notice === noticeId && targets.includes(one.runsOn ?? '') && !wasReached(notice, sessionId))
    }

    /** Looks at every session once; exposed for tests. Returns how many lines went in. */
    async tick(): Promise<number> {
        const before = this.typed
        this.turn++
        if (this.dayEnds()) await this.pass()
        else this.look()
        do {
            await Promise.all([...this.going.values()].map(({ done }) => done))
            await new Promise((resolve) => setImmediate(resolve))
        } while (this.going.size || this.looking)
        return this.typed - before
    }

    /** Several asked for in the same moment (busy sessions answer by the dozen) are one, with one read of the sessions. */
    private look(): void {
        this.looking ??= setImmediate(() => {
            this.looking = null
            if (this.dayEnds()) {
                this.poke()
                return
            }
            try {
                this.fill(NOTICE_LANES - [...this.going.values()].filter(({ since }) => performance.now() - since < NOTICE_LONG_MS).length)
            } catch (error) {
                console.error('[notices] look failed', error)
            }
        })
    }

    /** At the day's end: all that is left at once, and nothing more until each has ended. */
    private async pass(): Promise<void> {
        if (this.passing) return
        this.passing = true
        try {
            this.turn++
            await Promise.all(this.fill(Infinity))
        } catch (error) {
            console.error('[notices] look failed', error)
        } finally {
            this.passing = false
        }
    }

    /** Starts as many as there is `room` for, from the sessions and notices as they are now. */
    private fill(room: number): Promise<void>[] {
        const begun: Promise<void>[] = []
        if (room <= 0 || this.stopped || this.deps.holding?.() || !this.live()) return begun
        const now = this.now()
        const notices = this.deps.store.list()
        const sessions = this.deps.sessions()
        this.noteSeen(sessions, notices, now)
        const drafts = [...this.drafts].map(([sessionId, { id }]) => ({ sessionId, id, work: () => this.finishDraft(sessionId, sessions) }))
        const jobs = this.jobsIn(sessions, notices, now).map((job) => ({ sessionId: job.sessionId, id: job.notice.id, work: () => this.run(job) }))
        // with room for all, the order is the notices' own
        const last = (sessionId: string): number => room === Infinity ? 0 : this.taken.get(sessionId) ?? 0
        for (const { sessionId, id, work } of [...drafts, ...jobs].sort((a, b) => last(a.sessionId) - last(b.sessionId))) {
            if (room <= 0) break
            if (last(sessionId) === this.turn || this.going.has(sessionId)) continue
            room--
            this.taken.set(sessionId, this.turn)
            const runsOn = sessions.find((session) => session.id === sessionId)?.runsOn
            const done = this.finish(sessionId, work)
            begun.push(done)
            this.going.set(sessionId, { notice: id, runsOn, since: performance.now(), done })
        }
        return begun
    }

    private dayEnds(): boolean {
        const now = this.now()
        return dayKey(now) !== dayKey(new Date(now.getTime() + NOTICE_DAY_ENDS_MS))
    }

    private async finish(sessionId: string, work: () => Promise<boolean>): Promise<void> {
        try {
            if (await work()) this.typed++
        } catch (error) {
            console.error('[notices] one session failed', sessionId, error)
        } finally {
            this.going.delete(sessionId)
        }
        if (!this.dayEnds()) this.look()
    }

    /** What is still to type: active notices × target agent sessions not reached yet, then release lines. */
    jobs(): Job[] {
        return this.jobsIn(this.deps.sessions(), this.deps.store.list(), this.now())
    }

    /** `notices` as read before noteSeen: its seenAt records are not what a job is told by. */
    private jobsIn(sessions: NoticeSessionInfo[], notices: Notice[], now: Date): Job[] {
        const jobs: Job[] = []
        const macs = this.deps.macs?.() ?? []
        for (const notice of notices.slice().reverse()) {
            if (noticeActive(notice, now)) {
                for (const session of sessions) {
                    if (!session.agent || !targetMatches(notice.target, session)) continue
                    if (wasReached(notice, session.id) || !typedFromHere(notice, session, macs)) continue
                    jobs.push({ notice, sessionId: session.id, kind: 'notice' })
                }
            }
            if (notice.releasedAt !== undefined) {
                for (const sessionId of notice.releaseTo ?? []) {
                    const release = notice.sessions[sessionId]?.release
                    if (!release || release.sentAt !== undefined || release.leftAt !== undefined) continue
                    // a release record is there only for a session this Mac was to tell when it was released
                    if (!sessions.some((s) => s.id === sessionId && s.agent)) continue
                    jobs.push({ notice, sessionId, kind: 'release' })
                }
            }
        }
        return jobs
    }

    private noteSeen(sessions: NoticeSessionInfo[], notices: Notice[], now: Date): void {
        const macs = this.deps.macs?.() ?? []
        for (const notice of notices) {
            if (!noticeActive(notice, now)) continue
            const unseen = sessions.filter((s) => !notice.sessions[s.id] && !notice.reached?.includes(s.id) && targetMatches(notice.target, s) && typedFromHere(notice, s, macs)).map((s) => s.id)
            if (unseen.length) this.deps.store.noteSeen(notice.id, unseen, now.getTime())
        }
    }

    /** A notice in effect, or a release line not typed yet. */
    private live(): boolean {
        return liveIn(this.deps.store.list(), this.now())
    }

    private async run(job: Job): Promise<boolean> {
        const { store } = this.deps
        const fresh = store.get(job.notice.id)
        if (!fresh) return false
        if (job.kind === 'notice' && !noticeActive(fresh, this.now())) return false
        const line = job.kind === 'notice' ? noticeLine(fresh) : releaseLine(fresh)
        const version = fresh.updatedAt
        const allowedBeforeWrite = job.kind === 'notice' ? () => {
            const current = store.get(job.notice.id)
            const session = this.deps.sessions().find(({ id }) => id === job.sessionId)
            return !!current && current.updatedAt === version && noticeActive(current, this.now()) &&
                !!session?.agent && targetMatches(current.target, session)
        } : undefined
        const typedAt = this.now().getTime()
        let result: NoticeAttempt
        try {
            result = await this.deps.attempt(job.sessionId, line, this.deps.quietMs ?? NOTICE_QUIET_MS, allowedBeforeWrite)
        } catch (error) {
            console.warn('[notices] delivery failed', job.sessionId, error)
            result = { status: 'waiting', reason: 'failed' }
        }
        const at = this.now().getTime()
        if (result.status === 'gone') return false
        if (result.status === 'waiting') {
            this.wait(job, result.reason, at)
            return false
        }
        this.deps.onTyped?.(job.sessionId, line, typedAt, fresh)
        if (result.status === 'sent') {
            if (job.kind === 'notice') store.noteSent(job.notice.id, job.sessionId, at)
            else store.noteReleaseSent(job.notice.id, job.sessionId, at)
        } else if (result.status === 'unknown') {
            store.noteUnknown(job.notice.id, job.sessionId, job.kind, at)
        } else if (job.kind === 'notice') {
            store.noteLeft(job.notice.id, job.sessionId, at)
            if (!this.stopped && result.retry) this.drafts.set(job.sessionId, { id: job.notice.id, line, leftAt: at, retry: result.retry })
        } else {
            store.noteReleaseLeft(job.notice.id, job.sessionId, at)
        }
        return true
    }

    private async finishDraft(sessionId: string, sessions: NoticeSessionInfo[]): Promise<boolean> {
        const { store } = this.deps
        const draft = this.drafts.get(sessionId)!
        this.drafts.delete(sessionId)
        const session = sessions.find(s => s.id === sessionId)
        if (!session?.agent) return false
        const active = () => {
            const notice = store.get(draft.id)
            return !this.stopped && !!notice && noticeActive(notice, this.now()) && noticeLine(notice) === draft.line &&
                notice.sessions[sessionId]?.leftAt === draft.leftAt && targetMatches(notice.target, session) &&
                typedFromHere(notice, session, this.deps.macs?.() ?? [])
        }
        if (!active()) return false
        const result = await draft.retry(active).catch(() => 'stop')
        if (result === 'wait' && active()) this.drafts.set(sessionId, draft)
        if (result !== 'sent' && result !== 'unknown') return false
        store.resolveLeft(draft.id, sessionId, draft.leftAt, result, this.now().getTime())
        return result === 'sent'
    }

    private wait(job: Job, reason: NoticeWaitReason, at: number): void {
        if (job.kind === 'notice') this.deps.store.noteWaiting(job.notice.id, job.sessionId, reason, at)
        else this.deps.store.noteReleaseWaiting(job.notice.id, job.sessionId, reason, at)
    }

    private schedule(delay = this.deps.tickMs ?? NOTICE_TICK_MS): void {
        this.timer = setTimeout(async () => {
            this.timer = null
            if (this.dayEnds()) {
                await this.pass()
                if (!this.stopped && !this.timer && this.live()) this.schedule()
            } else {
                this.turn++
                this.poke()
            }
        }, delay)
        this.timer.unref?.()
    }

    private clearTimer(): void {
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
    }

    private now(): Date {
        return this.deps.now?.() ?? new Date()
    }
}

function liveIn(notices: Notice[], now: Date): boolean {
    return notices.some((notice) =>
        noticeActive(notice, now) ||
        (notice.releaseTo ?? []).some((id) => {
            const release = notice.sessions[id]?.release
            return release !== undefined && release.sentAt === undefined && release.leftAt === undefined
        })
    )
}
