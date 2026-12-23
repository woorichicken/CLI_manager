import type { Notice, NoticeSessionView } from '../shared/types'
import type { HostSessionsHost } from './HostSessions'
import { remoteAnswerError } from './RemoteControlApi'
import { noticeActive, noticeMacTakesPart, noticeMacWanted, typedLine, type NoticeFromMac, type NoticeMac, type NoticeRemoval, type NoticeStore } from './NoticeStore'

export const NOTICE_SHARE_TICK_MS = 10_000
/** An app that has no route for notices is asked again after this: it may have been updated. */
export const NOTICE_OLDER_RETRY_MS = 10 * 60_000
/** Another Mac's session rows are asked again at most this often while someone looks at the list. */
const NOTICE_ROWS_MS = 8_000

/** Another Mac this one lists, once however many entries lead to it. */
export interface NoticeShareMac {
    id: string | null
    name: string
    targets: string[]
    host: HostSessionsHost
    reachable: boolean
    /** Its app takes shared work (decision 0034); null while it has not answered yet. */
    current: boolean | null
}

export interface NoticeShareDeps {
    store: NoticeStore
    me(): { id: string; name: string }
    macs(): NoticeShareMac[]
    /** A host's token is read only while this Mac's own Control API is on (decision 0005). */
    apiOn?(): boolean
    call(host: HostSessionsHost, path: string, body: unknown): Promise<{ status: number; body: Buffer }>
    tickMs?: number
    now?: () => number
}

/** The part of a notice another Mac gets. Sessions this Mac typed into itself are named, so they are not typed into again. */
function forMac(notice: Notice, me: { id: string; name: string }, recipients: string[]): NoticeFromMac {
    const reached = Object.entries(notice.sessions).filter(([, record]) => typedLine(record)).map(([id]) => id)
    return {
        id: notice.id, origin: me, recipients, text: notice.text, target: notice.target, until: notice.until,
        createdAt: notice.createdAt, updatedAt: notice.updatedAt, reached,
        ...(notice.releasedAt !== undefined ? { releasedAt: notice.releasedAt, releaseTo: (notice.releaseTo ?? []).filter((id) => !reached.includes(id)) } : {}),
        ...(notice.releaseText ? { releaseText: notice.releaseText } : {})
    }
}

/**
 * Brings the notices made here to the other Macs they are for (decision 0034) — from this Mac to each directly, never
 * passed on by a third: a notice is typed into an agent's input. Each version is sent until that Mac says it has it;
 * taking it twice changes nothing there. A Mac that is off gets it when it answers, while the notice lasts.
 */
export class NoticeShare {
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly older = new Map<string, number>()
    private readonly busy = new Map<string, Promise<void>>()
    private rowsAt = 0

    constructor(private readonly deps: NoticeShareDeps) {}

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    start(): void {
        this.timer ??= setInterval(() => void this.tick(), this.deps.tickMs ?? NOTICE_SHARE_TICK_MS)
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** The other Macs, as the delivery and the list judge them. */
    macs(): NoticeMac[] {
        return this.deps.macs().map((mac) => ({ id: mac.id, name: mac.name, targets: mac.targets, takes: this.takes(mac) }))
    }

    private takes(mac: NoticeShareMac): NoticeMac['takes'] {
        if (mac.current === null) return 'unknown'
        return mac.current && mac.id !== null && (this.older.get(mac.id) ?? 0) <= this.now() ? 'yes' : 'older'
    }

    async tick(rows = false): Promise<void> {
        if (this.deps.apiOn?.() === false) return
        // read once a tick, whatever the number of Macs: each read is the whole config file
        const notices = this.deps.store.list().filter((notice) => !notice.origin)
        const removals = this.deps.store.removals()
        if (!notices.length && !removals.length) return
        await Promise.all(this.deps.macs().map((mac) => {
            if (mac.id === null || !mac.reachable || this.takes(mac) !== 'yes') return undefined
            const running = this.busy.get(mac.id)
            if (running) return running
            const bring = this.bring(mac, mac.id, notices, removals, rows).catch((error) => console.warn(`[notices] could not bring notices to ${mac.name}:`, error instanceof Error ? error.message : error))
                .finally(() => this.busy.delete(mac.id!))
            this.busy.set(mac.id, bring)
            return bring
        }))
    }

    /** The list is looked at: the other Macs' rows are asked again, not more often than every few seconds. */
    lookedAt(): void {
        if (this.now() - this.rowsAt < NOTICE_ROWS_MS) return
        this.rowsAt = this.now()
        void this.tick(true)
    }

    private async bring(mac: NoticeShareMac, macId: string, notices: Notice[], removals: NoticeRemoval[], rows: boolean): Promise<void> {
        const { store } = this.deps
        for (const removal of removals) {
            if (!removal.macs.includes(macId)) continue
            const answer = await this.send(mac, macId, removal.id, { origin: this.deps.me(), removed: true })
            if (answer) store.noteRemovalTold(removal.id, macId, this.now())
        }
        const due = notices.filter((notice) => {
            const has = notice.delivered?.[macId]
            if (!has) return noticeMacWanted(notice, mac) && noticeActive(notice, new Date(this.now()))
            return has.version !== notice.updatedAt || rows
        })
        for (const notice of due) {
            const recipients = this.macs().filter((entry) => noticeMacTakesPart(notice, entry)).map((entry) => entry.name)
            // noted before it is sent: when the answer is lost, a removal still reaches that Mac
            if (!notice.delivered?.[macId]) store.noteDelivered(notice.id, macId, { name: mac.name, version: 0, rows: [] })
            const answer = await this.send(mac, macId, notice.id, forMac(notice, this.deps.me(), recipients))
            if (answer) store.noteDelivered(notice.id, macId, { name: mac.name, version: notice.updatedAt, rows: answer })
        }
    }

    /** The other Mac's session rows, or null when it did not take it. */
    private async send(mac: NoticeShareMac, macId: string, noticeId: string, body: unknown): Promise<NoticeSessionView[] | null> {
        const answer = await this.deps.call(mac.host, `/v1/notices/${encodeURIComponent(noticeId)}/from-mac`, body)
        if (answer.status === 200) return readRows(JSON.parse(answer.body.toString('utf-8')))
        const { code, message } = remoteAnswerError(answer.body, answer.status)
        if (code === 'no_route') {
            this.older.set(macId, this.now() + NOTICE_OLDER_RETRY_MS)
            this.deps.store.forgetDelivered(noticeId, macId)
        } else console.warn(`[notices] ${mac.name} did not take a notice: ${code} ${message}`)
        return null
    }
}

const STATES = new Set<NoticeSessionView['state']>(['read', 'sent', 'left', 'pending', 'skipped'])
const ROWS_MAX = 500

/** Rows another Mac gave: only what the list shows, each checked. */
export function readRows(value: unknown): NoticeSessionView[] {
    const raw = value && typeof value === 'object' ? (value as { sessions?: unknown }).sessions : undefined
    if (!Array.isArray(raw)) return []
    return raw.slice(0, ROWS_MAX).flatMap((entry): NoticeSessionView[] => {
        const row = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
        if (typeof row.sessionId !== 'string' || typeof row.name !== 'string' || !STATES.has(row.state as never)) return []
        const time = (key: string): Record<string, number> => (typeof row[key] === 'number' && Number.isFinite(row[key]) ? { [key]: row[key] as number } : {})
        const release = (row.release && typeof row.release === 'object' ? row.release : null) as Record<string, unknown> | null
        return [{
            sessionId: row.sessionId.slice(0, 64), name: row.name.slice(0, 200), workspaceName: typeof row.workspaceName === 'string' ? row.workspaceName.slice(0, 200) : '',
            state: row.state as NoticeSessionView['state'], ...time('at'), ...time('sentAt'), ...time('readAt'),
            ...(typeof row.reason === 'string' ? { reason: row.reason.slice(0, 32) as NoticeSessionView['reason'] } : {}),
            ...(release && typeof release.at === 'number' && ['sent', 'left', 'pending'].includes(release.state as string)
                ? { release: { state: release.state as 'sent', at: release.at, ...(typeof release.reason === 'string' ? { reason: release.reason.slice(0, 32) as never } : {}) } }
                : {})
        }]
    })
}
