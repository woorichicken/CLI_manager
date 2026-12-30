import type { Notice, NoticeSessionView } from '../shared/types'
import type { OwnerCallResult } from './OwnerCalls'
import type { HostSessionsHost } from './HostSessions'
import { remoteAnswerError } from './RemoteControlApi'
import { noticeActive, noticeGoesTo, supportsNoticeReply, REACHED_MAX, reachedSessions, type NoticeFromMac, type NoticeMac, type NoticeOrigin, type NoticeStore } from './NoticeStore'

export const NOTICE_SHARE_TICK_MS = 10_000
/** An app that has no route for notices is asked again after this: it may have been updated. */
export const NOTICE_OLDER_RETRY_MS = 10 * 60_000
/** Another Mac's session rows are asked again at most this often while someone looks at the list. */
const NOTICE_ROWS_MS = 8_000
/** …and this often while a session of another Mac waits: what was reached there is known here too. */
const NOTICE_WAITING_ROWS_MS = 60_000
/** The delivery asks which Macs there are on every pass; finding out reads settings and sessions. */
const MACS_KEPT_MS = 2_500
export const NOTICE_COPIES_PATH = '/v1/notice-copies'

/** Another Mac this one lists, once however many entries lead to it. */
export interface NoticeShareMac {
    id: string | null
    name: string
    targets: string[]
    host: HostSessionsHost
    reachable: boolean
    /** Its app takes shared work (decision 0034); null while it has not answered yet. */
    current: boolean | null
    /** The Mac is there, its Control API is not. */
    apiOff?: boolean
    /** Not in the person's group: only the end of a notice it was given before goes there. */
    outside?: boolean
}

export interface NoticeShareDeps {
    store: NoticeStore
    me(): { id: string; name: string }
    macs(): NoticeShareMac[]
    /** A host's token is read only while this Mac's own Control API is on (decision 0005). */
    apiOn?(): boolean
    /** This notice is being typed into a session of the Mac with these targets, and not noted yet. */
    typing?(noticeId: string, targets: string[]): boolean
    readOwner?(macId: string, path: string): Promise<OwnerCallResult>
    call(host: HostSessionsHost, path: string, body: unknown): Promise<{ status: number; body: Buffer }>
    tickMs?: number
    now?: () => number
}

/** A copy as the Mac that holds it says it stands. */
interface CopyThere {
    version: number
    rows: NoticeSessionView[]
}

function forMac(notice: Notice): NoticeFromMac {
    return {
        id: notice.id, text: notice.text, target: notice.target, until: notice.until, createdAt: notice.createdAt, updatedAt: notice.updatedAt, reached: reachedSessions(notice),
        ...(notice.requestReply && notice.releasedAt === undefined ? { requestReply: true } : {}),
        ...(notice.releasedAt !== undefined ? { releasedAt: notice.releasedAt, releaseTo: (notice.releaseTo ?? []).slice(-REACHED_MAX) } : {}),
        ...(notice.releaseText ? { releaseText: notice.releaseText } : {})
    }
}

/**
 * Brings the notices made here to the other Macs they are for (decision 0034) — from this Mac to each directly, never
 * passed on by a third: a notice is typed into an agent's input. Each version is sent until that Mac says it has it;
 * taking it twice changes nothing there. What has gone meanwhile is not sent as news: on the first contact, and whenever
 * something it was told of is gone, a Mac gets the list of the notices it should have and drops the rest — so nothing
 * depends on this Mac remembering for how long the other was off.
 */
export class NoticeShare {
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly noReplyUntil = new Map<string, number>()
    private readonly older = new Map<string, number>()
    private readonly busy = new Map<string, { again: boolean; run?: Promise<void> }>()
    /** By Mac id: the notices it was told to keep since it last answered. */
    private readonly told = new Map<string, Set<string>>()
    private wasOutside = new Set<string>()
    private readonly rowsFrom = new Map<string, number>()
    private rowsAt = 0
    private known: { at: number; macs: NoticeMac[] } | null = null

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
        const now = this.now()
        if (this.known && now - this.known.at < MACS_KEPT_MS) return this.known.macs
        const here = this.deps.apiOn?.() === false
        const macs = this.deps.macs().map((mac): NoticeMac => ({
            ...(mac.id && this.noReplyUntil.has(mac.id) ? { needsReplyUpdate: true } : {}),
            id: mac.id, name: mac.name, targets: mac.targets, takes: this.takes(mac), ...(here ? { apiOff: 'here' } : mac.apiOff ? { apiOff: 'there' } : {}), ...(mac.outside ? { outside: true as const } : {})
        }))
        this.known = { at: now, macs }
        return macs
    }

    private takes(mac: NoticeShareMac): NoticeMac['takes'] {
        if (mac.current === null) return 'unknown'
        return mac.current && mac.id !== null && (this.older.get(mac.id) ?? 0) <= this.now() ? 'yes' : 'older'
    }

    async tick(rows = false): Promise<void> {
        if (this.deps.apiOn?.() === false) return
        const macs = this.deps.macs()
        // one that left the group, or comes back, is told from the start: it drops what is not for it
        const outside = new Set(macs.flatMap((mac) => (mac.outside && mac.id ? [mac.id] : [])))
        for (const id of this.told.keys()) if (outside.has(id) !== this.wasOutside.has(id) || !macs.some((mac) => mac.id === id)) this.told.delete(id)
        this.wasOutside = outside
        await Promise.all(macs.map((mac) => {
            const { id } = mac
            if (id === null) return undefined
            if (!mac.reachable || (mac.outside && !this.deps.store.list().some((notice) => notice.delivered?.[id]))) {
                this.told.delete(id)
                return undefined
            }
            const outside = mac.outside && (this.older.get(id) ?? 0) <= this.now()
            return outside || this.takes(mac) === 'yes' ? this.bringOnce(mac, id, rows) : undefined
        }))
    }

    /** One round to a Mac at a time; what changes meanwhile (this round's own notes too) makes one more. */
    private bringOnce(mac: NoticeShareMac, macId: string, rows: boolean): Promise<void> | undefined {
        const running = this.busy.get(macId)
        if (running) {
            running.again = true
            return running.run
        }
        const round: { again: boolean; run?: Promise<void> } = { again: false }
        this.busy.set(macId, round)
        round.run = (async () => {
            try {
                await this.bring(mac, macId, rows)
                while (round.again && (this.older.get(macId) ?? 0) <= this.now()) {
                    round.again = false
                    await this.bring(mac, macId, false)
                }
            } catch (error) {
                console.warn(`[notices] could not bring notices to ${mac.name}:`, error instanceof Error ? error.message : error)
            } finally {
                this.busy.delete(macId)
            }
        })()
        return round.run
    }

    /** The list is looked at: the other Macs' rows are asked again, not more often than every few seconds. */
    lookedAt(): void {
        if (this.now() - this.rowsAt < NOTICE_ROWS_MS) return
        this.rowsAt = this.now()
        void this.tick(true)
    }

    private belongs(notice: Notice, mac: NoticeShareMac): boolean {
        if (notice.requestReply && notice.releasedAt === undefined && this.noReplyUntil.has(mac.id!)) return false
        if (mac.outside) return !notice.origin && notice.releasedAt !== undefined && !!notice.delivered?.[mac.id!]
        return !notice.origin && noticeGoesTo(notice, mac.id!) && (noticeActive(notice, new Date(this.now())) || !!notice.delivered?.[mac.id!])
    }

    private origin(): NoticeOrigin {
        const me = this.deps.me()
        return { ...me, former: this.deps.store.originIds(me.id) }
    }

    private async bring(mac: NoticeShareMac, macId: string, rows: boolean): Promise<void> {
        const { store } = this.deps
        let canRequestReply = false
        if ((this.noReplyUntil.get(macId) ?? 0) <= this.now()) {
            this.noReplyUntil.delete(macId)
            const pending = store.list().some(notice => notice.requestReply && notice.releasedAt === undefined &&
                this.belongs(notice, mac) && notice.delivered?.[macId]?.version !== notice.updatedAt)
            if (pending) {
                const health = await this.deps.readOwner?.(macId, '/v1/health')
                canRequestReply = !!health?.ok && supportsNoticeReply(health.body)
                if (health?.ok && !canRequestReply) this.noReplyUntil.set(macId, this.now() + NOTICE_OLDER_RETRY_MS)
                this.known = null
            }
        }
        if (!(await this.readLeaving(mac, macId))) return
        const meant = store.list().filter((notice) => this.belongs(notice, mac))
        const ids = new Set(meant.map((notice) => notice.id))
        const told = this.told.get(macId)
        const waiting = meant.some((notice) => notice.delivered?.[macId]?.rows.some((row) => row.state === 'pending')) && this.now() - (this.rowsFrom.get(macId) ?? 0) >= NOTICE_WAITING_ROWS_MS
        if (!told || rows || waiting || [...told].some((id) => !ids.has(id))) {
            const there = await this.keep(mac, macId, [...ids])
            if (!there) return
            this.told.set(macId, ids)
            this.rowsFrom.set(macId, this.now())
            for (const { id } of meant) this.noteThere(id, mac, macId, there.get(id))
        }
        for (const { id } of meant) {
            // read again: another one's answer was waited for, and this one may have ended or gone meanwhile
            const notice = store.get(id)
            const has = notice?.delivered?.[macId]
            if (!notice || !this.belongs(notice, mac) || has?.version === notice.updatedAt) continue
            if (notice.requestReply && notice.releasedAt === undefined && !canRequestReply) continue
            // a line on its way into one of that Mac's sessions is not noted yet; the next round names it
            if (!has && this.deps.typing?.(id, mac.targets)) continue
            const version = notice.updatedAt // an edit while it is on its way is a version of its own
            // noted before it goes: when the answer is lost that Mac may have it, and still hears of its end
            this.told.get(macId)?.add(id)
            if (!has) store.noteDelivered(id, macId, { name: mac.name, version: 0, rows: [] })
            const body = await this.post(mac, macId, `${NOTICE_COPIES_PATH}/${encodeURIComponent(id)}`, { origin: this.origin(), notice: forMac(notice) })
            if (!body && !has && this.older.has(macId)) store.forgetDelivered(id, macId)
            if (!body) continue
            store.noteDelivered(id, macId, { name: mac.name, version, rows: readRows(body) })
        }
    }

    /**
     * Notices no longer for that Mac: how its sessions stand is asked once more before it is told to drop them, or one
     * the line went into since the last answer would be known to nobody here. False when it did not answer.
     */
    private async readLeaving(mac: NoticeShareMac, macId: string): Promise<boolean> {
        if (mac.outside) return true
        const told = this.told.get(macId)
        const mine = this.deps.store.list().filter((notice) => !notice.origin && notice.delivered?.[macId])
        const leaving = mine.filter((notice) => !this.belongs(notice, mac) && (!told || told.has(notice.id)))
        if (!leaving.length) return true
        const there = await this.keep(mac, macId, [...mine.filter((notice) => this.belongs(notice, mac)), ...leaving].map(({ id }) => id))
        if (!there) return false
        for (const { id } of leaving) {
            const copy = there.get(id)
            if (copy) this.deps.store.noteDelivered(id, macId, { name: mac.name, ...copy })
        }
        return true
    }

    /** What that Mac says of one notice; it has none (lost, or dropped when this was not for it): sent again while it is in effect. */
    private noteThere(id: string, mac: NoticeShareMac, macId: string, copy: CopyThere | undefined): void {
        const notice = this.deps.store.get(id)
        const has = notice?.delivered?.[macId]
        if (!notice || (!has && !copy)) return
        if (copy) this.deps.store.noteDelivered(id, macId, { name: mac.name, ...copy })
        else if (has && noticeActive(notice, new Date(this.now()))) this.deps.store.noteDelivered(id, macId, { ...has, version: 0 })
    }

    /** Tells a Mac which notices made here it should have, and hears how the ones it has stand. */
    private async keep(mac: NoticeShareMac, macId: string, ids: string[]): Promise<Map<string, CopyThere> | null> {
        const body = await this.post(mac, macId, NOTICE_COPIES_PATH, { origin: this.origin(), keep: ids })
        if (!body) return null
        const copies = Array.isArray(body.copies) ? (body.copies as unknown[]) : []
        return new Map(copies.flatMap((entry): Array<[string, CopyThere]> => {
            const copy = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
            return typeof copy.id === 'string' && ids.includes(copy.id) && typeof copy.version === 'number' ? [[copy.id, { version: copy.version, rows: readRows(copy) }]] : []
        }))
    }

    private async post(mac: NoticeShareMac, macId: string, path: string, body: unknown): Promise<Record<string, unknown> | null> {
        const answer = await this.deps.call(mac.host, path, body)
        if (answer.status === 200) {
            this.older.delete(macId)
            const parsed = JSON.parse(answer.body.toString('utf-8')) as unknown
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
        }
        const { code, message } = remoteAnswerError(answer.body, answer.status)
        if (code === 'no_route') {
            this.older.set(macId, this.now() + NOTICE_OLDER_RETRY_MS)
            this.known = null
        } else {
            this.older.delete(macId)
            console.warn(`[notices] ${mac.name} did not take a notice: ${code} ${message}`)
        }
        return null
    }
}

const STATES = new Set<NoticeSessionView['state']>(['read', 'sent', 'left', 'unknown', 'pending', 'skipped'])
const ROWS_MAX = 500

/** Unpack the extra flag sent alongside the legacy state by noticeRowForMac. */
function stateFromMac(row: Record<string, unknown>): NoticeSessionView['state'] | null {
    if (row.state === 'left' && row.unconfirmed === true) return 'unknown'
    const state = row.state as NoticeSessionView['state']
    return STATES.has(state) ? state : null
}

/** Rows another Mac gave: only what the list shows, each checked. */
export function readRows(value: unknown): NoticeSessionView[] {
    const raw = value && typeof value === 'object' ? (value as { sessions?: unknown }).sessions : undefined
    if (!Array.isArray(raw)) return []
    return raw.slice(0, ROWS_MAX).flatMap((entry): NoticeSessionView[] => {
        const row = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
        const state = stateFromMac(row)
        if (typeof row.sessionId !== 'string' || typeof row.name !== 'string' || !state) return []
        const time = (key: string): Record<string, number> => (typeof row[key] === 'number' && Number.isFinite(row[key]) ? { [key]: row[key] as number } : {})
        const release = (row.release && typeof row.release === 'object' ? row.release : null) as Record<string, unknown> | null
        const releaseState = release && stateFromMac(release)
        return [{
            sessionId: row.sessionId.slice(0, 64), name: row.name.slice(0, 200), workspaceName: typeof row.workspaceName === 'string' ? row.workspaceName.slice(0, 200) : '',
            state, ...time('at'), ...time('sentAt'), ...time('readAt'),
            ...(typeof row.reason === 'string' ? { reason: row.reason.slice(0, 32) as NoticeSessionView['reason'] } : {}),
            ...(release && typeof release.at === 'number' && releaseState && releaseState !== 'read' && releaseState !== 'skipped'
                ? { release: { state: releaseState, at: release.at, ...(typeof release.reason === 'string' ? { reason: release.reason.slice(0, 32) as never } : {}) } }
                : {})
        }]
    })
}
