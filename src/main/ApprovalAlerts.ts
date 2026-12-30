import { appLog } from './appLog'
import type { OpenCodeFrame } from './opencodePrompt'
import type { TimedApproval } from './promptScreen'

export const APPROVAL_TICK_MS = 1000
/** A hook's alert waits this long for the screen: the dialog is drawn just after the hook, and its deadline is worth telling. */
export const HOOK_SETTLE_MS = 1500
/** A hook this close to a dialog's first sight speaks of that dialog. */
export const SAME_WINDOW_MS = 5000
/** The countdown only falls; one that rose by more than a redraw's jitter belongs to another dialog. */
const COUNTDOWN_ROSE_SECONDS = 2
/** xterm parses output asynchronously: a read this soon after output may have missed its tail. */
const PARSE_SETTLE_MS = 500

export interface ApprovalAlert {
    title: string
    body: string
    silent: boolean
}

export interface ShownAlert {
    close(): void
}

export type DesktopNotificationKind = 'approval' | 'cron' | 'usage'

interface NotificationEvents {
    once(event: 'show' | 'close', listener: () => void): void
    once(event: 'failed', listener: (event: unknown, message: string) => void): void
}

export function watchNotificationFailure<T extends NotificationEvents>(notification: T, kind: DesktopNotificationKind, release: () => void, pending: Set<T>): void {
    pending.add(notification)
    const settled = () => pending.delete(notification)
    notification.once('show', settled)
    notification.once('close', settled)
    notification.once('failed', (_event, message) => {
        settled()
        release()
        // Decision 0039: keep only the system error code, never the localized message or a path.
        const cause = /[(（]([^()（）/]*UNErrorDomain[^()（）/]*)[)）]\.?\s*$/u.exec(message)?.[1] ?? ''
        const code = /^\D*?(-?\d{1,6})\D*$/u.exec(cause)?.[1]
        appLog.event('notification-failed', { kind, error: code ? `UNErrorDomain.${code}` : 'other' })
    })
}

interface Deps {
    mirror: {
        ids(): string[]
        hasExited(id: string): boolean
        lastOutputAt(id: string): number
        timedApproval(id: string): TimedApproval | null
        opencodePrompt?(id: string, session: string): OpenCodeFrame | null
    }
    sessionName(id: string): string | null
    /** The hook still says the session waits on the person (index.ts shownHookStatus). */
    hookWaits(id: string): boolean
    isSeen(id: string): boolean
    /** Another Mac may show this session too and nobody is at this one: a banner without a sound. */
    isSilentHere(id: string): boolean
    enabled(): boolean
    show(sessionId: string, alert: ApprovalAlert): ShownAlert
    phone(sessionId: string, alert: { title: string; body: string }): void
    now?: () => number
}

type ScreenAsk = TimedApproval | { key: 'opencode-question' | 'opencode-permission'; secondsLeft: null }

interface OpenWindow {
    found: ScreenAsk
    firstSeenAt: number
    missed: boolean
    announced: boolean
    alert: ShownAlert | null
}

interface HookAsk {
    at: number
    detail?: string
}

/**
 * Tells the person that an agent waits for an approval, once per dialog, and takes the alert back when the dialog is
 * gone. Two sources: the screen, for dialogs that block themselves after a countdown (no hook needed), and Claude's
 * hooks for the rest. Never answers a dialog and never types.
 */
export class ApprovalAlerts {
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly windows = new Map<string, OpenWindow>()
    private readonly reads = new Map<string, { at: number; found: ScreenAsk | null }>()
    private readonly pendingHooks = new Map<string, HookAsk>()
    private readonly hookAlerts = new Map<string, { at: number; alert: ShownAlert }>()

    constructor(private readonly deps: Deps) {}

    start(): void {
        this.timer ??= setInterval(() => this.safeTick(), APPROVAL_TICK_MS)
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        for (const id of new Set([...this.windows.keys(), ...this.hookAlerts.keys(), ...this.pendingHooks.keys()])) this.forget(id)
        this.reads.clear()
    }

    /** A hook said the agent waits on the person: a permission request, or a nudge while nothing was waiting. */
    hookAsked(id: string, detail?: string): void {
        this.pendingHooks.set(id, { at: this.now(), detail })
    }

    /** This session's question reaches the phone from here; switched off, the phone's own question alert stands. */
    tells(id: string): boolean {
        return this.deps.enabled() && this.deps.mirror.timedApproval(id) !== null
    }

    forget(id: string): void {
        this.windows.get(id)?.alert?.close()
        this.windows.delete(id)
        this.closeHookAlert(id)
        this.pendingHooks.delete(id)
        this.reads.delete(id)
    }

    tick(): void {
        if (!this.deps.enabled()) {
            for (const id of new Set([...this.windows.keys(), ...this.hookAlerts.keys(), ...this.pendingHooks.keys()])) this.forget(id)
            return
        }
        const live = new Set(this.deps.mirror.ids())
        for (const id of new Set([...this.reads.keys(), ...this.windows.keys()])) if (!live.has(id)) this.forget(id)
        for (const id of live) {
            if (this.deps.mirror.hasExited(id)) {
                this.forget(id)
                continue
            }
            this.followWindow(id)
        }
        for (const id of [...this.hookAlerts.keys()]) if (!this.deps.hookWaits(id) || this.deps.isSeen(id)) this.closeHookAlert(id)
        for (const [id, ask] of [...this.pendingHooks]) this.settleHook(id, ask)
    }

    private followWindow(id: string): void {
        const { found, fresh } = this.read(id)
        const open = this.windows.get(id)
        if (!found) {
            if (!open) return
            if (open.missed) {
                open.alert?.close()
                this.windows.delete(id)
                return
            }
            // one blank read may be the dialog between two redraws: look again next tick before calling it answered
            open.missed = true
            this.reads.delete(id)
            return
        }
        const same = open !== undefined && open.found.key === found.key && (found.secondsLeft === null ||
            (open.found.secondsLeft !== null && found.secondsLeft <= open.found.secondsLeft + COUNTDOWN_ROSE_SECONDS))
        const window = same ? open : this.openWindow(id, found)
        window.missed = false
        if (fresh) window.found = found
        if (this.deps.isSeen(id)) {
            window.alert?.close()
            window.alert = null
            return
        }
        if (window.announced) return
        window.announced = true
        const alert = found.secondsLeft === null ? this.openCodeAlert(id, found.key) : this.windowAlert(id, found.secondsLeft)
        window.alert = this.deps.show(id, { ...alert, silent: this.deps.isSilentHere(id) })
    }

    private openWindow(id: string, found: ScreenAsk): OpenWindow {
        const now = this.now()
        this.windows.get(id)?.alert?.close()
        const hookAlert = this.hookAlerts.get(id)
        const told = hookAlert !== undefined && now - hookAlert.at <= SAME_WINDOW_MS
        if (hookAlert && !told) hookAlert.alert.close()
        this.hookAlerts.delete(id)
        const window: OpenWindow = {
            found,
            firstSeenAt: now,
            missed: false,
            announced: told,
            alert: told ? hookAlert.alert : null
        }
        this.windows.set(id, window)
        if (found.secondsLeft !== null) this.deps.phone(id, this.windowAlert(id, found.secondsLeft))
        return window
    }

    private settleHook(id: string, ask: HookAsk): void {
        const window = this.windows.get(id)
        if (window) {
            // behind an older dialog this ask waits its turn: the next dialog, or its end, settles it
            if (window.firstSeenAt >= ask.at - SAME_WINDOW_MS) this.pendingHooks.delete(id)
            return
        }
        if (this.now() - ask.at < HOOK_SETTLE_MS) return
        this.pendingHooks.delete(id)
        if (!this.deps.hookWaits(id) || this.deps.isSeen(id)) return
        this.closeHookAlert(id)
        const name = this.deps.sessionName(id)
        const alert = this.deps.show(id, {
            title: name ? `${name} needs you` : 'Agent needs you',
            body: ask.detail ? `Waiting for approval: ${ask.detail}` : 'An agent is waiting for your input',
            silent: this.deps.isSilentHere(id)
        })
        this.hookAlerts.set(id, { at: ask.at, alert })
    }

    /** The command is left out: a lock screen shows this, and a command can carry a key. */
    private windowAlert(id: string, secondsLeft: number): { title: string; body: string } {
        const until = new Date(this.now() + secondsLeft * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
        const left = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`
        return {
            title: `${this.deps.sessionName(id) ?? 'An agent'} needs your approval`,
            body: `Blocked automatically in ${left} (at ${until}) unless you answer.`
        }
    }

    private openCodeAlert(id: string, key: string): { title: string; body: string } {
        const name = this.deps.sessionName(id) ?? 'OpenCode'
        return key === 'opencode-permission'
            ? { title: name + ' needs your approval', body: 'OpenCode is waiting for permission.' }
            : { title: name + ' needs you', body: 'OpenCode is waiting for your answer.' }
    }

    private openCodeAsk(id: string): ScreenAsk | null {
        const panel = this.deps.mirror.opencodePrompt?.(id, id)
        if (!panel) return null
        return { key: panel.menu.kind === 'permission' ? 'opencode-permission' : 'opencode-question', secondsLeft: null }
    }

    private read(id: string): { found: ScreenAsk | null; fresh: boolean } {
        const cached = this.reads.get(id)
        if (cached && this.deps.mirror.lastOutputAt(id) < cached.at - PARSE_SETTLE_MS) return { found: cached.found, fresh: false }
        const found = this.deps.mirror.timedApproval(id) ?? this.openCodeAsk(id)
        this.reads.set(id, { at: this.now(), found })
        return { found, fresh: true }
    }

    private closeHookAlert(id: string): void {
        this.hookAlerts.get(id)?.alert.close()
        this.hookAlerts.delete(id)
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private safeTick(): void {
        try {
            this.tick()
        } catch (error) {
            console.error('[approval-alerts] tick failed:', error)
        }
    }
}
