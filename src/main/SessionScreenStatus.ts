import { retryWords, type AgentRetry } from '../shared/conversation'
import type { TurnEnd } from './ConversationService'
import type { AgentStatusUpdate, SessionScreenState, SessionScreenStatus, SessionScreenStatusMessage } from '../shared/types'
import type { UnseenDone } from './UnseenDone'
import { hookSaysRunning } from './hookRunning'

/**
 * Sidebar status dots without hooks (Settings > Sidebar "Show Session Status").
 *
 * Every second, read each session's screen mirror (decision 0008 keeps one for
 * every terminal) and send the renderer only the sessions whose dot changed.
 * The same screen rules as the Related dialog's "Working" / "Waiting for you"
 * and the Control API's awaitingInput, so the three never disagree on a question.
 *
 * Off means off: no timer, no reads, no IPC. Output and a changed snapshot
 * after reconnect both invalidate the cached screen.
 */

/** A dot a second late is fine; the Related dialog peeks every 2s. */
export const SESSION_SCREEN_STATUS_INTERVAL_MS = 1000
const AGENTS_FRONT_CHECK_MS = 5000

/**
 * xterm parses output asynchronously. A read within this long of the last
 * output may have seen the screen before the tail landed, so it is read again
 * on the next tick before being trusted.
 */
const PARSE_SETTLE_MS = 500

interface ScreenReader {
    ids(): string[]
    hasExited(id: string): boolean
    lastOutputAt(id: string): number
    snapshotVersion?(id: string): number
    screenStatus(id: string): { busy: boolean; question: string | null; retry?: AgentRetry }
    showsIdleInputBox?(id: string): boolean
    showsRunningAgents?(id: string): boolean
}

interface Deps {
    mirror: ScreenReader
    hookStatus: (sessionId: string) => AgentStatusUpdate | null
    lastTurnDone?: (sessionId: string) => TurnEnd | undefined
    /**
     * The API error a session's last turn ended on, from its transcript (fb-1123 3239a243), or null. Asked only for
     * a session neither working nor asking; expected to cost a stat when nothing changed (ApiErrorTails).
     */
    lastTurnError?: (sessionId: string) => string | null
    claudeInFront?: (sessionId: string) => Promise<boolean>
    /** The Mac that session runs on says so. */
    agentsRunThere?: (sessionId: string) => boolean
    publish: (message: SessionScreenStatusMessage) => void
    /**
     * Turns that ended while the person was not looking show as `done` (green), here and on the phone; the phone's
     * alerts read `done` as `idle` (PhonePush.onStatus).
     */
    unseenDone?: UnseenDone
    /** Test instrumentation: how long one tick took and how many sessions it covered. */
    onTick?: (ms: number, sessions: number) => void
    now?: () => number
}

interface ScreenRead {
    busy: boolean
    question: string | null
    retry?: AgentRetry
    idleBox: boolean
    readAt: number
    version?: number
}

export class SessionScreenStatusPoller {
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly reads = new Map<string, ScreenRead>()
    private readonly shown = new Map<string, SessionScreenStatus>()
    /**
     * What judge() said last tick, before `done` is applied — the turn-ended edge is read from it. An entry goes when
     * its session closes (tick) or the reader stops; an agent that exited stays here as idle (its mirror lives on with
     * the shell) and only its `done` mark is dropped (markUnseen's `hasExited`).
     */
    private readonly judged = new Map<string, { state: SessionScreenState; since: number; at: number }>()
    private readonly fronts = new Map<string, { askedAt: number; claude: boolean }>()
    private agents: string[] = []
    /**
     * Whether the sidebar shows the dots (Settings › Sidebar 「Show Session Status」). The poller can also run for
     * the Board tab alone (agent visualisation ③); then it judges and sends as usual but says `enabled: false`, so
     * the sidebar rows and session tabs keep their old badges.
     */
    private sidebarShown = true

    constructor(private readonly deps: Deps) {}

    /** Shown in the sidebar or not, without touching the timer or the marks (a Board tab can keep it running). */
    setSidebarShown(shown: boolean): void {
        if (this.sidebarShown === shown) return
        this.sidebarShown = shown
        if (this.timer) this.deps.publish({ enabled: shown, running: true, reset: false, changes: [] })
    }

    get running(): boolean {
        return this.timer !== null
    }

    start(): void {
        if (this.timer) return
        this.deps.publish({ enabled: this.sidebarShown, running: true, reset: true, changes: [] })
        this.timer = setInterval(() => this.safeTick(), SESSION_SCREEN_STATUS_INTERVAL_MS)
        this.safeTick()
    }

    /**
     * Judge now instead of on the next 1s tick: what counts as «seen» just changed (the main window gained or lost
     * focus, other sessions came on screen). Without it a session the person just looked at kept its green dot for up
     * to a second, and one that ended as they looked away stayed blank as long (#235 review). Does nothing while off.
     */
    nudge(): void {
        if (this.timer) this.safeTick()
    }

    /** A throw inside a main-process timer is an uncaught exception (an error dialog); a dot is not worth that. */
    private safeTick(): void {
        try {
            this.tick()
        } catch (err) {
            console.error('[session-screen-status] tick failed:', err)
        }
    }

    stop(): void {
        if (!this.timer) return
        clearInterval(this.timer)
        this.timer = null
        this.reads.clear()
        this.shown.clear()
        this.judged.clear()
        this.fronts.clear()
        this.agents = []
        // a turn that ends while the reader is off is never seen ending: no marks survive a stop
        this.deps.unseenDone?.clear()
        this.deps.publish({ enabled: false, running: false, reset: true, changes: [] })
    }

    /** What a window that just (re)loaded should show. */
    snapshot(): SessionScreenStatusMessage {
        return { enabled: this.running && this.sidebarShown, running: this.running, reset: true, changes: [...this.shown.values()], ...(this.agents.length > 0 ? { agentsRun: this.agents } : {}) }
    }

    agentsRun(id: string): boolean {
        return this.agents.includes(id)
    }

    /** One pass over every session. Public for tests; returns what changed. */
    tick(): SessionScreenStatus[] {
        const started = performance.now()
        const now = this.deps.now?.() ?? Date.now()
        const ids = this.deps.mirror.ids()
        const changes: SessionScreenStatus[] = []

        for (const id of ids) {
            const next = this.markUnseen(id, this.judge(id, now), now)
            const prev = this.shown.get(id)
            if (next.state === 'idle' && !next.noReply) {
                if (prev) {
                    this.shown.delete(id)
                    changes.push(next)
                }
                continue
            }
            if (!prev || prev.state !== next.state || prev.question !== next.question || prev.error !== next.error || prev.retry !== next.retry || prev.unseenSince !== next.unseenSince) {
                this.shown.set(id, next)
                changes.push(next)
            }
        }

        // Closed sessions lose their mirror; drop their dot with them.
        const live = new Set(ids)
        for (const id of [...this.shown.keys()]) {
            if (live.has(id)) continue
            this.shown.delete(id)
            changes.push({ sessionId: id, state: 'idle' })
        }
        for (const id of [...this.reads.keys()]) {
            if (!live.has(id)) this.reads.delete(id)
        }
        for (const id of [...this.fronts.keys()]) {
            if (!live.has(id) || this.deps.mirror.hasExited(id)) this.fronts.delete(id)
        }
        for (const id of [...this.judged.keys()]) {
            if (live.has(id)) continue
            this.judged.delete(id)
            this.deps.unseenDone?.forget(id)
        }

        const agentsRun = ids.filter((id) => this.showsAgents(id))
        const moved = agentsRun.join() !== this.agents.join()
        this.agents = agentsRun
        if (changes.length > 0 || moved) this.deps.publish({ enabled: this.sidebarShown, running: true, reset: false, changes, ...(moved ? { agentsRun } : {}) })
        this.deps.onTick?.(performance.now() - started, ids.length)
        return changes
    }

    /** An idle session whose turn ended unseen shows as `done`; everything else as judged. */
    private markUnseen(id: string, judged: SessionScreenStatus, now: number): SessionScreenStatus {
        const previous = this.judged.get(id)
        if (previous?.state === judged.state) previous.at = now
        else this.judged.set(id, { state: judged.state, since: Math.max(previous?.at ?? 0, now - SESSION_SCREEN_STATUS_INTERVAL_MS), at: now })
        const unseen = this.deps.unseenDone
        if (judged.state === 'idle') {
            if (this.deps.mirror.hasExited(id)) {
                unseen?.forget(id)
                return judged
            }
            if (this.shown.get(id)?.noReply) judged = { ...judged, noReply: true }
            if (previous?.state === 'working') {
                const done = this.deps.lastTurnDone?.(id)
                if (done?.noReply && done.client === 'notice') {
                    const after = done.started ? Math.floor(previous.since / 1000) * 1000 : previous.since
                    const at = Date.parse(done.at)
                    if (at >= after && at <= now + SESSION_SCREEN_STATUS_INTERVAL_MS) judged = { ...judged, noReply: true }
                }
            }
        }
        if (!unseen) return judged
        const since = unseen.observe(id, previous?.state, judged.state, now, judged.noReply)
        return since === null ? judged : { ...judged, state: 'done', unseenSince: since }
    }

    private judge(id: string, now: number): SessionScreenStatus {
        if (this.deps.mirror.hasExited(id)) return { sessionId: id, state: 'idle' }

        let read = this.reads.get(id)
        const version = this.deps.mirror.snapshotVersion?.(id)
        if (!read || version !== read.version || this.deps.mirror.lastOutputAt(id) >= read.readAt - PARSE_SETTLE_MS) {
            read = { ...this.deps.mirror.screenStatus(id), idleBox: this.deps.mirror.showsIdleInputBox?.(id) ?? false, readAt: now, version }
            this.reads.set(id, read)
        }

        const hook = this.deps.hookStatus(id)
        if (read.question !== null || hook?.awaitingInput === true) {
            const question = read.question ?? hook?.detail
            return question ? { sessionId: id, state: 'waiting', question } : { sessionId: id, state: 'waiting' }
        }
        const state: SessionScreenState = read.busy || hookSaysRunning(hook, read, now) ? 'working' : 'idle'
        if (state === 'working' && read.retry) return { sessionId: id, state, retry: retryWords(read.retry) }
        if (state === 'idle') {
            // a turn that ended on an API error (the connection dropped): red until the next turn starts
            const error = this.lastTurnError(id)
            if (error) return { sessionId: id, state: 'error', error }
        }
        return { sessionId: id, state }
    }

    /**
     * A killed Claude Code leaves its last screen, and a live one out of focus in a low pane prints nothing while it waits
     * (2.1.358, recorded): only the program in front tells them apart.
     */
    private showsAgents(id: string): boolean {
        if (this.deps.mirror.hasExited(id) || !this.deps.mirror.showsRunningAgents?.(id)) return false
        if (this.deps.agentsRunThere?.(id)) return true
        const front = this.fronts.get(id) ?? { askedAt: -Infinity, claude: false }
        this.fronts.set(id, front)
        const now = performance.now()
        if (now - front.askedAt >= AGENTS_FRONT_CHECK_MS) {
            front.askedAt = now
            void (this.deps.claudeInFront?.(id) ?? Promise.resolve(false)).catch(() => false).then((claude) => { front.claude = claude })
        }
        return front.claude
    }

    private lastTurnError(id: string): string | null {
        try {
            return this.deps.lastTurnError?.(id) ?? null
        } catch (err) {
            console.error('[session-screen-status] could not read the last turn:', err)
            return null
        }
    }
}
