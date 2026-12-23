import { randomUUID } from 'crypto'
import type {
    Notice,
    NoticeDelivered,
    NoticeMacs,
    NoticeMacView,
    NoticePush,
    NoticeSessionRecord,
    NoticeSessionView,
    NoticeTarget,
    NoticeView,
    NoticeWaitReason
} from '../shared/types'
import { normalizeTag, parseSessionWorkRole, type SessionWorkRole } from '../shared/sessionLabels'
import type { RelationStore } from './SessionRelations'

export const NOTICES_KEY = 'notices'
export const NOTICES_CHANNEL = 'notices'

/** What the person writes. Longer is refused, not cut: a notice cut mid-sentence says something else. */
export const NOTICE_TEXT_MAX = 2000
/** Notices kept at once, ended ones included. A caller that makes more is refused until some are removed. */
export const NOTICES_MAX = 100
/** An ended notice (expired or released) is kept this long for its record, then dropped at startup. */
export const NOTICE_ENDED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** Longest a notice may run, counted in days from today; «until released» has no end. */
export const NOTICE_MAX_DAYS = 366
/** Entries in each list of a target. */
const TARGET_LIST_MAX = 200

/**
 * The words the app puts around the person's text. English like the rest of the app (repository rule); one place,
 * so another language is one edit.
 */
export const NOTICE_WORDS = {
    noticeUntil: (mmdd: string) => `[Notice · until ${mmdd}]`,
    noticeUntilReleased: '[Notice · until released]',
    released: '[Notice released]',
    releasedDefault: (text: string) => `This notice no longer applies: ${text}`,
    tail: '(No reply needed — keep doing what you were doing.)'
} as const

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** YYYY-MM-DD of `date` in this Mac's time zone. */
export function dayKey(date: Date): string {
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A real calendar date written YYYY-MM-DD. */
export function isDayKey(value: string): boolean {
    const match = DATE_PATTERN.exec(value)
    if (!match) return false
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
    const date = new Date(year, month - 1, day)
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

/** The last day of a notice that runs `days` days starting today: 1 is today. */
export function untilForDays(days: number, now = new Date()): string {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days - 1)
    return dayKey(end)
}

/** Whether the notice is still pushed: not released, and today is not past its last day. */
export function noticeActive(notice: Pick<Notice, 'until' | 'releasedAt' | 'stoppedHere'>, now = new Date()): boolean {
    if (notice.releasedAt !== undefined || notice.stoppedHere !== undefined) return false
    return notice.until === null || notice.until >= dayKey(now)
}

export function noticeStatus(notice: Pick<Notice, 'until' | 'releasedAt' | 'stoppedHere'>, now = new Date()): NoticeView['status'] {
    if (notice.releasedAt !== undefined || notice.stoppedHere !== undefined) return 'released'
    return noticeActive(notice, now) ? 'active' : 'expired'
}

export function noticePrefix(until: string | null): string {
    return until === null ? NOTICE_WORDS.noticeUntilReleased : NOTICE_WORDS.noticeUntil(until.slice(5))
}

/**
 * What is typed into a session: the prefix, the person's text, and the tail asking the agent not to answer.
 * One line stays one line (no paste needed); several lines keep their breaks, the tail on its own line.
 */
export function noticeLine(notice: Pick<Notice, 'text' | 'until'>): string {
    return joinLine(noticePrefix(notice.until), notice.text)
}

export function releaseLine(notice: Pick<Notice, 'text' | 'releaseText'>): string {
    const body = notice.releaseText?.trim() ? notice.releaseText.trim() : NOTICE_WORDS.releasedDefault(notice.text)
    return joinLine(NOTICE_WORDS.released, body)
}

function joinLine(prefix: string, text: string): string {
    const body = text.trim()
    return body.includes('\n') ? `${prefix} ${body}\n${NOTICE_WORDS.tail}` : `${prefix} ${body} ${NOTICE_WORDS.tail}`
}

/** What a target needs to know about a session. */
export interface NoticeSessionInfo {
    id: string
    name: string
    workspaceName: string
    folderId?: string
    tags?: string[]
    role?: SessionWorkRole
    /** An agent session (Claude, Codex, Antigravity, OpenCode). A shell is a target but never typed into. */
    agent: boolean
    /** Another Mac's own session shown here: the ssh destination it runs on. */
    runsOn?: string
    /** Opened on this Mac by another one: that Mac's name. */
    openedFrom?: string
}

/** How another Mac takes notices: itself, not at all (an app from before decision 0034), or it has not answered yet. */
export type TakesNotices = 'yes' | 'older' | 'unknown'

export interface NoticeMac {
    /** Null: an app too old to say who it is. */
    id: string | null
    name: string
    targets: string[]
    takes: TakesNotices
}

export function noticeMacWanted(notice: Pick<Notice, 'macs'>, mac: Pick<NoticeMac, 'id'>): boolean {
    return notice.macs === 'all' || (Array.isArray(notice.macs) && mac.id !== null && notice.macs.includes(mac.id))
}

/** That Mac types the notice into its own sessions: it has it, or gets it. */
export function noticeMacTakesPart(notice: Pick<Notice, 'macs' | 'delivered'>, mac: NoticeMac): boolean {
    return (mac.id !== null && !!notice.delivered?.[mac.id]) || (mac.takes !== 'older' && noticeMacWanted(notice, mac))
}

/**
 * Whether this Mac types the notice into the session — one Mac does (decision 0034): a session another Mac owns is that
 * Mac's, unless its app cannot take notices; a session another Mac opened here is the opener's, when the notice goes there.
 */
export function typedFromHere(notice: Pick<Notice, 'macs' | 'origin' | 'recipients' | 'delivered'>, session: NoticeSessionInfo, macs: readonly NoticeMac[]): boolean {
    if (notice.macs === undefined && !notice.origin) return true
    if (session.runsOn) {
        const mac = macs.find((entry) => entry.targets.includes(session.runsOn!))
        return !notice.origin && !!mac && mac.takes === 'older' && noticeMacWanted(notice, mac) && !(mac.id !== null && notice.delivered?.[mac.id])
    }
    if (session.openedFrom) {
        const names = notice.origin ? [notice.origin.name, ...(notice.recipients ?? [])] : macs.filter((mac) => noticeMacTakesPart(notice, mac)).map((mac) => mac.name)
        return !names.includes(session.openedFrom)
    }
    return true
}

export function targetMatches(target: NoticeTarget, session: NoticeSessionInfo): boolean {
    if (target.all) return true
    if (target.sessionIds?.includes(session.id)) return true
    if (session.folderId && target.folderIds?.includes(session.folderId)) return true
    if (session.role && target.roles?.includes(session.role)) return true
    if (target.tags?.length && session.tags?.length) {
        const wanted = new Set(target.tags.map((t) => t.toLowerCase()))
        if (session.tags.some((t) => wanted.has(t.toLowerCase()))) return true
    }
    return false
}

export function targetIsEmpty(target: NoticeTarget): boolean {
    return !target.all && !target.sessionIds?.length && !target.folderIds?.length && !target.tags?.length && !target.roles?.length
}

export function describeTarget(target: NoticeTarget, folderName: (id: string) => string | undefined = () => undefined): string {
    if (target.all) return 'All sessions'
    const parts: string[] = []
    const ids = target.sessionIds ?? []
    if (ids.length) parts.push(ids.length === 1 ? '1 session' : `${ids.length} sessions`)
    for (const id of target.folderIds ?? []) parts.push(`folder ${folderName(id) ?? '(removed)'}`)
    for (const tag of target.tags ?? []) parts.push(`tag ${tag}`)
    for (const role of target.roles ?? []) parts.push(`role ${role}`)
    return parts.join(' · ') || 'No sessions'
}

export type Checked<T> = ({ ok: true } & T) | { ok: false; message: string }

/** A notice's text as sent: required, kept as written apart from the space around it. */
export function checkNoticeText(value: unknown): Checked<{ text: string }> {
    if (typeof value !== 'string' || !value.trim()) return { ok: false, message: 'text is required' }
    const text = value.replace(/\r\n?/g, '\n').trim().replace(/^[ \t]+$/gm, '')
    if (text.length > NOTICE_TEXT_MAX) return { ok: false, message: `text is limited to ${NOTICE_TEXT_MAX} characters` }
    return { ok: true, text }
}

/**
 * How long a notice runs, from what a caller sent: `until` (YYYY-MM-DD, today or later), `days` (1 = today only),
 * or `untilReleased: true` / `until: null`. Exactly one. `required: false` (an edit) allows none.
 */
export function checkNoticeUntil(
    input: { until?: unknown; days?: unknown; untilReleased?: unknown },
    options: { required: boolean },
    now = new Date()
): Checked<{ until?: string | null }> {
    const given = [input.until !== undefined, input.days !== undefined && input.days !== null, input.untilReleased === true].filter(Boolean).length
    if (given === 0) return options.required ? { ok: false, message: 'Give how long it runs: until (YYYY-MM-DD), days, or untilReleased: true' } : { ok: true }
    if (given > 1) return { ok: false, message: 'Give only one of until, days and untilReleased' }
    if (input.untilReleased === true || input.until === null) return { ok: true, until: null }
    if (input.until !== undefined) {
        if (typeof input.until !== 'string' || !isDayKey(input.until.trim())) return { ok: false, message: 'until must be a date written YYYY-MM-DD, or null for until released' }
        const until = input.until.trim()
        if (until < dayKey(now)) return { ok: false, message: 'until is in the past' }
        if (until > untilForDays(NOTICE_MAX_DAYS, now)) return { ok: false, message: `A notice runs at most ${NOTICE_MAX_DAYS} days; use untilReleased for longer` }
        return { ok: true, until }
    }
    const days = typeof input.days === 'string' ? Number(input.days) : input.days
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > NOTICE_MAX_DAYS) {
        return { ok: false, message: `days must be a whole number from 1 (today only) to ${NOTICE_MAX_DAYS}` }
    }
    return { ok: true, until: untilForDays(days, now) }
}

/**
 * A target as a caller sent it. Session ids and folders are checked by the caller's resolvers (they name sessions
 * and folders that exist); tags are normalized; roles must be known. Nothing given is refused.
 */
export function checkNoticeTarget(
    value: unknown,
    resolve: { session(ref: string): string | null; folder(ref: string): string | null }
): Checked<{ target: NoticeTarget }> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'to must be an object: { all: true } or sessions, folders, tags, roles' }
    const input = value as Record<string, unknown>
    const known = new Set(['all', 'sessions', 'sessionIds', 'folders', 'folderIds', 'tags', 'roles'])
    const unknown = Object.keys(input).find((key) => !known.has(key))
    if (unknown) return { ok: false, message: `Unknown target "${unknown}": use all, sessions, folders, tags or roles` }
    const list = (key: string, alias: string): Checked<{ values: string[] }> => {
        const raw = input[key] ?? input[alias]
        if (raw === undefined || raw === null) return { ok: true, values: [] }
        const items = typeof raw === 'string' ? [raw] : raw
        if (!Array.isArray(items) || items.some((v) => typeof v !== 'string')) return { ok: false, message: `${key} must be a list of strings` }
        if (items.length > TARGET_LIST_MAX) return { ok: false, message: `${key} is limited to ${TARGET_LIST_MAX} entries` }
        return { ok: true, values: (items as string[]).map((v) => v.trim()).filter(Boolean) }
    }
    if (input.all !== undefined && input.all !== true && input.all !== false) return { ok: false, message: 'all must be true' }
    const target: NoticeTarget = {}
    if (input.all === true) target.all = true

    const sessions = list('sessions', 'sessionIds')
    if (!sessions.ok) return sessions
    const sessionIds: string[] = []
    for (const ref of sessions.values) {
        const id = resolve.session(ref)
        if (!id) return { ok: false, message: `No session "${ref}"` }
        if (!sessionIds.includes(id)) sessionIds.push(id)
    }
    const folders = list('folders', 'folderIds')
    if (!folders.ok) return folders
    const folderIds: string[] = []
    for (const ref of folders.values) {
        const id = resolve.folder(ref)
        if (!id) return { ok: false, message: `No session folder "${ref}"` }
        if (!folderIds.includes(id)) folderIds.push(id)
    }
    const tags = list('tags', 'tags')
    if (!tags.ok) return tags
    const tagList: string[] = []
    for (const tag of tags.values.map(normalizeTag).filter(Boolean)) {
        if (!tagList.some((t) => t.toLowerCase() === tag.toLowerCase())) tagList.push(tag)
    }
    const roles = list('roles', 'roles')
    if (!roles.ok) return roles
    const roleList: SessionWorkRole[] = []
    for (const value of roles.values) {
        const role = parseSessionWorkRole(value)
        if (role === 'invalid' || role === null) return { ok: false, message: `Unknown role "${value}": use lead, work, talk or watch` }
        if (!roleList.includes(role)) roleList.push(role)
    }
    if (sessionIds.length) target.sessionIds = sessionIds
    if (folderIds.length) target.folderIds = folderIds
    if (tagList.length) target.tags = tagList
    if (roleList.length) target.roles = roleList
    if (targetIsEmpty(target)) return { ok: false, message: 'Say who gets it: to { all: true } or sessions, folders, tags, roles' }
    return { ok: true, target }
}

/** The state shown for a push: sent, left in the input box, or waiting. Null when nothing was tried yet. */
function pushState(push: NoticePush | undefined): { state: 'sent' | 'left' | 'pending'; at: number; reason?: NoticeWaitReason } | null {
    if (!push) return null
    if (push.sentAt !== undefined) return { state: 'sent', at: push.sentAt }
    if (push.leftAt !== undefined) return { state: 'left', at: push.leftAt }
    if (push.pending) return { state: 'pending', at: push.pending.since, reason: push.pending.reason }
    return null
}

/**
 * A notice with every session it reaches now, plus the sessions it already reached that are still open
 * (a notice whose target changed keeps their record). Shells are listed as skipped.
 */
export function viewNotice(
    notice: Notice,
    sessions: NoticeSessionInfo[],
    names: { folder(id: string): string | undefined; session(id: string): string | undefined },
    now = new Date(),
    macs: readonly NoticeMac[] = []
): NoticeView {
    const status = noticeStatus(notice, now)
    const rows: NoticeSessionView[] = []
    for (const session of sessions) {
        const record = notice.sessions[session.id]
        if (!typedLine(record) && !typedFromHere(notice, session, macs)) continue
        if (!record && (status !== 'active' || !targetMatches(notice.target, session))) continue
        const row: NoticeSessionView = { sessionId: session.id, name: session.name, workspaceName: session.workspaceName, state: 'pending' }
        const push = pushState(record)
        if (record?.readAt !== undefined) {
            row.state = 'read'
            row.at = record.readAt
            row.readAt = record.readAt
            if (record.sentAt !== undefined) row.sentAt = record.sentAt
        } else if (push && push.state !== 'pending') {
            row.state = push.state
            row.at = push.at
            if (record?.sentAt !== undefined) row.sentAt = record.sentAt
        } else if (!session.agent) {
            row.state = 'skipped'
            row.reason = 'shell'
        } else if (push) {
            row.at = push.at
            row.reason = push.reason
        } else {
            row.reason = status === 'active' ? 'starting' : undefined
        }
        const release = pushState(record?.release)
        if (release) row.release = release
        rows.push(row)
    }
    for (const mac of Object.values(notice.delivered ?? {})) {
        for (const row of mac.rows) if (!rows.some((kept) => kept.sessionId === row.sessionId)) rows.push({ ...row, mac: mac.name })
    }
    return {
        id: notice.id,
        text: notice.text,
        target: notice.target,
        targetLabel: describeTarget(notice.target, names.folder),
        until: notice.until,
        prefix: noticePrefix(notice.until),
        status,
        createdAt: notice.createdAt,
        updatedAt: notice.updatedAt,
        client: notice.client,
        createdBy: notice.createdBy ?? null,
        createdByName: notice.createdBy ? names.session(notice.createdBy) ?? null : null,
        releasedAt: notice.releasedAt ?? notice.stoppedHere ?? null,
        releaseText: notice.releaseText ?? null,
        sessions: rows,
        from: notice.origin?.name ?? null,
        macs: notice.origin ? [] : macViews(notice, macs, status === 'active')
    }
}

/** The line went in, or was left in the input box, from this Mac. */
export const typedLine = (record: NoticeSessionRecord | undefined): boolean => record?.sentAt !== undefined || record?.leftAt !== undefined

function macViews(notice: Notice, macs: readonly NoticeMac[], active: boolean): NoticeMacView[] {
    const views = Object.values(notice.delivered ?? {}).map((mac): NoticeMacView => ({ name: mac.name, state: mac.version === notice.updatedAt ? 'sent' : 'waiting' }))
    if (!active) return views
    for (const mac of macs) {
        if (!noticeMacWanted(notice, mac) || (mac.id !== null && notice.delivered?.[mac.id])) continue
        views.push({ name: mac.name, state: mac.takes === 'older' ? 'older' : 'waiting' })
    }
    return views
}

/** A notice as the Mac it was made on sends it to another; `reached`: sessions of the receiver that Mac already typed it into. */
export interface NoticeFromMac {
    id: string
    origin: { id: string; name: string }
    recipients: string[]
    text: string
    target: NoticeTarget
    until: string | null
    createdAt: number
    updatedAt: number
    releasedAt?: number
    releaseText?: string
    releaseTo?: string[]
    reached: string[]
}

/** A removed notice other Macs still hold a copy of. */
export interface NoticeRemoval {
    id: string
    macs: string[]
    at: number
}
const NOTICE_STOPPED_KEPT_MS = 60 * 24 * 60 * 60_000
export const NOTICE_REMOVALS_KEY = 'noticeRemovals'

export interface NoticePatch {
    text?: string
    target?: NoticeTarget
    until?: string | null
}

/**
 * Session notices (decision 0025): what the person wants every target session to know for a while («today, use the
 * work account»). Kept in electron-store with each target session's record — pushed when, left in the box, waiting
 * why, read when — so a restart never types one twice. Announced with `onChange`; main broadcasts it to the windows
 * and pokes the delivery.
 */
export class NoticeStore {
    constructor(
        private readonly store: RelationStore,
        private readonly onChange: (notices: Notice[]) => void = () => {}
    ) {}

    list(): Notice[] {
        return this.all()
    }

    get(id: string): Notice | null {
        return this.all().find((n) => n.id === id) ?? null
    }

    /** Null when the list is full (NOTICES_MAX). */
    create(input: { text: string; target: NoticeTarget; until: string | null; client: string; createdBy?: string; macs?: NoticeMacs }, now = Date.now()): Notice | null {
        const all = this.all()
        if (all.length >= NOTICES_MAX) return null
        const notice: Notice = {
            id: randomUUID(),
            text: input.text,
            target: input.target,
            until: input.until,
            createdAt: now,
            updatedAt: now,
            client: input.client,
            ...(input.createdBy ? { createdBy: input.createdBy } : {}),
            ...(input.macs ? { macs: input.macs } : {}),
            sessions: {}
        }
        this.save([notice, ...all])
        return notice
    }

    /**
     * Edits text, target or how long. A session the notice already reached keeps its record and is not typed into
     * again: an edit is for the sessions still to come, not a second push.
     */
    update(id: string, patch: NoticePatch, now = Date.now()): Notice | null {
        return this.change(id, (notice) => {
            if (patch.text !== undefined) notice.text = patch.text
            if (patch.target !== undefined) notice.target = patch.target
            if (patch.until !== undefined) notice.until = patch.until
            notice.updatedAt = Math.max(now, notice.updatedAt + 1)
            return true
        })
    }

    /** Ends it now. `to`: sessions that get the release line; `text`: what that line says. Released once. */
    release(id: string, input: { to: string[]; text?: string }, now = Date.now()): Notice | null | 'already' {
        const notice = this.get(id)
        if (!notice) return null
        if (notice.releasedAt !== undefined) return 'already'
        return this.change(id, (n) => {
            n.releasedAt = now
            n.updatedAt = Math.max(now, n.updatedAt + 1)
            if (input.text?.trim()) n.releaseText = input.text.trim()
            if (input.to.length) n.releaseTo = input.to
            for (const sessionId of input.to) n.sessions[sessionId] = { ...(n.sessions[sessionId] ?? {}), release: {} }
            return true
        })
    }

    remove(id: string, now = Date.now()): boolean {
        const all = this.all()
        const removed = all.find((n) => n.id === id)
        if (!removed) return false
        const macs = Object.keys(removed.delivered ?? {})
        if (macs.length) this.store.set(NOTICE_REMOVALS_KEY, [...this.removals(), { id, macs, at: now }])
        this.save(all.filter((n) => n.id !== id))
        return true
    }

    /** Removed notices some Mac still has to be told about. */
    removals(): NoticeRemoval[] {
        const kept = this.store.get(NOTICE_REMOVALS_KEY)
        return Array.isArray(kept) ? (kept as NoticeRemoval[]).filter((entry) => typeof entry?.id === 'string' && Array.isArray(entry.macs)) : []
    }

    /** That Mac removed its copy; a removal nobody could be told of is dropped with the retention. */
    noteRemovalTold(id: string, macId: string, now = Date.now()): void {
        this.store.set(NOTICE_REMOVALS_KEY, this.removals()
            .map((entry) => (entry.id === id ? { ...entry, macs: entry.macs.filter((mac) => mac !== macId) } : entry))
            .filter((entry) => entry.macs.length > 0 && now - entry.at < NOTICE_ENDED_RETENTION_MS))
    }

    /** Another Mac took this version, and says how its sessions stand. */
    noteDelivered(id: string, macId: string, delivered: NoticeDelivered): void {
        this.change(id, (notice) => {
            if (JSON.stringify(notice.delivered?.[macId]) === JSON.stringify(delivered)) return false
            notice.delivered = { ...notice.delivered, [macId]: delivered }
            return true
        })
    }

    /** That Mac's app has no route for notices: nothing of it was taken there. */
    forgetDelivered(id: string, macId: string): void {
        this.change(id, (notice) => {
            if (!notice.delivered?.[macId]) return false
            delete notice.delivered[macId]
            return true
        })
    }

    /**
     * Takes a notice made on another Mac, or a newer version of it. Sent again it changes nothing, so a lost answer costs
     * nothing. A session the other Mac already typed it into counts as reached here.
     */
    receive(sent: NoticeFromMac, ownSessions: ReadonlySet<string>, now = Date.now()): 'taken' | 'full' | 'not_yours' {
        const all = this.all()
        const kept = all.find((n) => n.id === sent.id)
        if (kept && kept.origin?.id !== sent.origin.id) return 'not_yours'
        if (kept && kept.updatedAt >= sent.updatedAt) return 'taken'
        if (!kept && all.length >= NOTICES_MAX) return 'full'
        const { reached, releaseTo, ...content } = sent
        const sessions = { ...(kept?.sessions ?? {}) }
        for (const id of reached) if (ownSessions.has(id) && !typedLine(sessions[id])) sessions[id] = { ...sessions[id], sentAt: now }
        const toTell = (releaseTo ?? []).filter((id) => ownSessions.has(id))
        for (const id of toTell) sessions[id] = { ...sessions[id], release: sessions[id]?.release ?? {} }
        const notice: Notice = { ...content, client: sent.origin.name, sessions, ...(kept?.stoppedHere ? { stoppedHere: kept.stoppedHere } : {}), ...(toTell.length ? { releaseTo: toTell } : {}) }
        this.save([notice, ...all.filter((n) => n.id !== sent.id)])
        return 'taken'
    }

    /** Ends a copy on this Mac alone; the other Macs, and the one it was made on, go on. */
    stopHere(id: string, now = Date.now()): void {
        this.change(id, (notice) => {
            if (!notice.origin || notice.stoppedHere !== undefined) return false
            notice.stoppedHere = now
            return true
        })
    }

    /** The Mac it was made on removed it. */
    dropCopy(id: string, originId: string): void {
        if (this.get(id)?.origin?.id === originId) this.remove(id)
    }

    noteSent(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'notice', { sentAt: now })
    }

    noteLeft(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'notice', { leftAt: now })
    }

    /** Target sessions open while the notice is in effect, shells included; one write for all the new ones. */
    noteSeen(id: string, sessionIds: string[], now = Date.now()): void {
        this.change(id, (notice) => {
            const fresh = sessionIds.filter((sessionId) => !notice.sessions[sessionId])
            for (const sessionId of fresh) notice.sessions[sessionId] = { ...(notice.sessions[sessionId] ?? {}), seenAt: now }
            return fresh.length > 0
        })
    }

    /** Saved only when the reason changed, so a session that stays busy is not a write on every tick. */
    noteWaiting(id: string, sessionId: string, reason: NoticeWaitReason, now = Date.now()): void {
        this.notePush(id, sessionId, 'notice', { pending: { reason, since: now } })
    }

    noteReleaseSent(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'release', { sentAt: now })
    }

    noteReleaseLeft(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'release', { leftAt: now })
    }

    noteReleaseWaiting(id: string, sessionId: string, reason: NoticeWaitReason, now = Date.now()): void {
        this.notePush(id, sessionId, 'release', { pending: { reason, since: now } })
    }

    /** The session read these notices through the Control API. The first read is the one kept. */
    noteRead(ids: string[], sessionId: string, now = Date.now()): void {
        const wanted = new Set(ids)
        const all = this.all()
        let changed = false
        for (const notice of all) {
            if (!wanted.has(notice.id) || notice.sessions[sessionId]?.readAt !== undefined) continue
            notice.sessions[sessionId] = { ...(notice.sessions[sessionId] ?? {}), readAt: now }
            changed = true
        }
        if (changed) this.save(all)
    }

    /** A session closed: its records go, and it no longer waits for a release line. */
    forget(sessionId: string): void {
        const all = this.all()
        let changed = false
        for (const notice of all) {
            if (notice.sessions[sessionId]) {
                delete notice.sessions[sessionId]
                changed = true
            }
            if (notice.releaseTo?.includes(sessionId)) {
                notice.releaseTo = notice.releaseTo.filter((id) => id !== sessionId)
                changed = true
            }
        }
        if (changed) this.save(all)
    }

    /** Startup: records of sessions that no longer exist, and notices ended longer ago than the retention. */
    prune(existingSessionIds: Set<string>, now = new Date()): void {
        const all = this.all()
        let changed = false
        const kept = all.filter((notice) => {
            // one stopped here alone is kept longer: gone, the next version from its Mac would start it again
            const endedAt = notice.releasedAt ?? (notice.until !== null && !noticeActive({ until: notice.until }, now) ? endOfDay(notice.until) : undefined)
                ?? (notice.stoppedHere !== undefined ? notice.stoppedHere + NOTICE_STOPPED_KEPT_MS : undefined)
            if (endedAt !== undefined && now.getTime() - endedAt > NOTICE_ENDED_RETENTION_MS) {
                changed = true
                return false
            }
            for (const sessionId of Object.keys(notice.sessions)) {
                if (existingSessionIds.has(sessionId)) continue
                delete notice.sessions[sessionId]
                changed = true
            }
            return true
        })
        if (changed) this.save(kept)
    }

    /** A line already typed (sent, or left in the box) keeps its record: nothing written later replaces it. */
    private notePush(id: string, sessionId: string, which: 'notice' | 'release', push: NoticePush): void {
        this.change(id, (notice) => {
            const record: NoticeSessionRecord = { ...(notice.sessions[sessionId] ?? {}) }
            const done = which === 'release' ? record.release : record
            if (done?.sentAt !== undefined || done?.leftAt !== undefined) return false
            if (push.pending && done?.pending?.reason === push.pending.reason) return false
            if (which === 'release') {
                record.release = push
            } else {
                delete record.pending
                delete record.sentAt
                delete record.leftAt
                Object.assign(record, push)
            }
            notice.sessions[sessionId] = record
            return true
        })
    }

    private change(id: string, edit: (notice: Notice) => boolean): Notice | null {
        const all = this.all()
        const notice = all.find((n) => n.id === id)
        if (!notice) return null
        if (!edit(notice)) return notice
        this.save(all)
        return notice
    }

    /** Newest first. A stored value that is not a notice is dropped, never trusted. */
    private all(): Notice[] {
        const stored = this.store.get(NOTICES_KEY)
        if (!Array.isArray(stored)) return []
        return (stored as unknown[])
            .filter(isNotice)
            .map((n) => ({ ...n, sessions: isRecord(n.sessions) ? { ...n.sessions } : {} }))
            .sort((a, b) => b.createdAt - a.createdAt)
    }

    private save(next: Notice[]): void {
        this.store.set(NOTICES_KEY, next)
        this.onChange(next)
    }
}

function endOfDay(key: string): number {
    const [y, m, d] = key.split('-').map(Number)
    return new Date(y, m - 1, d + 1).getTime()
}

function isRecord(value: unknown): value is Record<string, NoticeSessionRecord> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNotice(value: unknown): value is Notice {
    if (!value || typeof value !== 'object') return false
    const n = value as Partial<Notice>
    return (
        typeof n.id === 'string' &&
        typeof n.text === 'string' &&
        typeof n.createdAt === 'number' &&
        Boolean(n.target) && typeof n.target === 'object' &&
        (n.until === null || (typeof n.until === 'string' && isDayKey(n.until)))
    )
}
