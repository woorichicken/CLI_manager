import type { Notice, NoticeWaitReason } from '../shared/types'
import type { NoticeAttempt, NoticeRetry } from './ConversationService'
import { noticeActive, noticeLine, releaseLine, targetMatches, typedFromHere, wasReached, type NoticeMac, type NoticeSessionInfo, type NoticeStore } from './NoticeStore'

/** How often the delivery looks again while something is still to type. */
export const NOTICE_TICK_MS = 3000
/**
 * Quiet the screen must be before a line is typed — the first-prompt rule (AI Control API invariant 4: two seconds
 * quiet), so a line never lands while the agent is still drawing.
 */
export const NOTICE_QUIET_MS = 2000

export interface NoticeDeliveryDeps {
    store: NoticeStore
    sessions(): NoticeSessionInfo[]
    /** The other Macs, which type into their own sessions (decision 0034). */
    macs?(): NoticeMac[]
    /** ConversationService.deliverNotice */
    attempt(sessionId: string, text: string, quietMs: number): Promise<NoticeAttempt>
    /** A line went into a session (the Chat marks it as a notice). */
    onTyped?(sessionId: string, text: string, at: number, notice: Notice): void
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
 * a session that is working, asking or holding a draft is tried again on the next tick. One line per session per tick.
 */
export class NoticeDelivery {
    private timer: NodeJS.Timeout | null = null
    private running = false
    private stopped = false
    private readonly drafts = new Map<string, { id: string; line: string; leftAt: number; retry: NoticeRetry }>()

    constructor(private readonly deps: NoticeDeliveryDeps) {}

    /**
     * A notice changed: look now, and keep looking while one is in effect or a release line waits. While a notice
     * lasts the timer runs even with nothing to type — a session opened later, or one whose agent starts later,
     * is a target too, and no event says so. A pass with nothing to type reads the store and nothing else.
     */
    poke(): void {
        if (this.stopped) return
        if (!this.live()) {
            this.drafts.clear()
            this.clearTimer()
            return
        }
        this.clearTimer()
        this.schedule(0)
    }

    stop(): void {
        this.stopped = true
        this.drafts.clear()
        this.clearTimer()
    }

    /** A pass is typing: what it types is not noted yet. */
    get typing(): boolean {
        return this.running
    }

    /** One pass; exposed for tests. Returns how many lines went in. */
    async tick(): Promise<number> {
        return (await this.pass()).typed
    }

    /**
     * `live`: whether to look again, told by what the pass read when it typed nothing; null when it typed something
     * or did not run (another pass was running) — the caller reads the notices again.
     */
    private async pass(): Promise<{ typed: number; live: boolean | null }> {
        if (this.running) return { typed: 0, live: null }
        this.running = true
        let typed = 0
        let live: boolean | null = null
        try {
            const now = this.now()
            const sessions = this.deps.sessions()
            const notices = this.deps.store.list()
            this.noteSeen(sessions, notices, now)
            const bySession = new Map<string, Job>()
            for (const job of this.jobsIn(sessions, notices, now)) if (!bySession.has(job.sessionId)) bySession.set(job.sessionId, job)
            const retries = [...this.drafts.keys()].map(id => {
                bySession.delete(id)
                return this.finishDraft(id, sessions)
            })
            if (!retries.length && !bySession.size) live = liveIn(notices, now)
            const results = await Promise.all([...retries, ...[...bySession.values()].map((job) => this.run(job))])
            typed = results.filter(Boolean).length
        } finally {
            this.running = false
        }
        return { typed, live }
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
        const typedAt = this.now().getTime()
        let result: NoticeAttempt
        try {
            result = await this.deps.attempt(job.sessionId, line, this.deps.quietMs ?? NOTICE_QUIET_MS)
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

    private schedule(delay: number): void {
        this.timer = setTimeout(async () => {
            this.timer = null
            let passed: boolean | null = null
            try {
                passed = (await this.pass()).live
            } catch (error) {
                console.error('[notices] tick failed', error)
            }
            if (!this.stopped && !this.timer && (passed ?? this.live())) this.schedule(this.deps.tickMs ?? NOTICE_TICK_MS)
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
