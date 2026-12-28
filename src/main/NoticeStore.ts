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
export const NOTICE_REPLY_FEATURE = 'notice-request-reply'

export function supportsNoticeReply(health: unknown): boolean {
    const features = (health as { features?: unknown } | null)?.features
    return Array.isArray(features) && features.includes(NOTICE_REPLY_FEATURE)
}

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
    tail: '(No reply needed — keep doing what you were doing.)',
    reply: '(Please reply after you finish what you are doing.)'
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

export function noticeLine(notice: Pick<Notice, 'text' | 'until' | 'requestReply'>): string {
    return joinLine(noticePrefix(notice.until), notice.text, notice.requestReply === true)
}

export function releaseLine(notice: Pick<Notice, 'text' | 'releaseText'>): string {
    const body = notice.releaseText?.trim() ? notice.releaseText.trim() : NOTICE_WORDS.releasedDefault(notice.text)
    return joinLine(NOTICE_WORDS.released, body)
}

function joinLine(prefix: string, text: string, requestReply = false): string {
    const tail = requestReply ? NOTICE_WORDS.reply : NOTICE_WORDS.tail
    const body = text.trim()
    return `${prefix} ${body}${body.includes('\n') ? '\n' : ' '}${tail}`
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
    /** It runs in another Mac's CLI Manager, shown here: the ssh destination it runs on. */
    runsOn?: string
}

/** How another Mac takes notices: itself, not at all (an app from before decision 0034), or it has not answered yet. */
export type TakesNotices = 'yes' | 'older' | 'unknown'

export interface NoticeMac {
    /** Null: an app too old to say who it is. */
    id: string | null
    name: string
    targets: string[]
    takes: TakesNotices
    needsReplyUpdate?: boolean
    /** Nothing goes there while this holds: this Mac's Control API is off, or that Mac's is. */
    apiOff?: 'here' | 'there'
    /** Not in the person's group (decision 0035): it gets nothing new, only the end of what it was given before. */
    outside?: true
}

export function noticeMacWanted(notice: Pick<Notice, 'macs'>, mac: Pick<NoticeMac, 'id'>): boolean {
    return notice.macs === 'all' || (Array.isArray(notice.macs) && mac.id !== null && notice.macs.includes(mac.id))
}

/**
 * …and its end to a Mac it is no longer for, when that Mac has a session the end is told to: nobody else types there.
 * Once that Mac has the end it keeps it: the line may still wait there when the session's row here is closed.
 */
export function noticeGoesTo(notice: Pick<Notice, 'macs' | 'updatedAt' | 'releasedAt' | 'releaseTo' | 'delivered'>, macId: string): boolean {
    if (noticeMacWanted(notice, { id: macId })) return true
    const there = notice.releasedAt === undefined ? undefined : notice.delivered?.[macId]
    return !!there && (there.version === notice.updatedAt || there.rows.some((row) => notice.releaseTo?.includes(row.sessionId)))
}

const runsOnMac = (session: NoticeSessionInfo, macs: readonly NoticeMac[]): NoticeMac | undefined => macs.find((mac) => mac.targets.includes(session.runsOn!))

/**
 * Whether this Mac types the notice into the session — one Mac does (decision 0034): the one the session runs on, whoever
 * opened or shows it. Only while that Mac's app cannot take notices does the Mac the notice was made on type there.
 */
export function typedFromHere(notice: Pick<Notice, 'macs' | 'origin' | 'delivered'>, session: NoticeSessionInfo, macs: readonly NoticeMac[]): boolean {
    if ((notice.macs === undefined && !notice.origin) || !session.runsOn) return true
    if (notice.origin) return false
    const mac = runsOnMac(session, macs)
    return !!mac && !mac.outside && mac.takes === 'older' && noticeMacWanted(notice, mac) && !(mac.id !== null && notice.delivered?.[mac.id])
}

/** …and its release line: also into a session of an updated Mac that never got the notice — it ended before it was sent there. */
export function releasedFromHere(notice: Notice, session: NoticeSessionInfo, macs: readonly NoticeMac[]): boolean {
    if (typedFromHere(notice, session, macs)) return true
    const mac = notice.origin ? undefined : runsOnMac(session, macs)
    return !!mac && wasReached(notice, session.id) && !(mac.id !== null && notice.delivered?.[mac.id])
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

/** Older peers drop rows with an unfamiliar state, risking a second copy. Keep the distinction in an extra field. */
export function noticeRowForMac(row: NoticeSessionView): NoticeSessionView {
    const unknown = { state: 'left', unconfirmed: true } as const
    return {
        ...row,
        ...(row.state === 'unknown' ? unknown : {}),
        ...(row.release?.state === 'unknown' ? { release: { ...row.release, ...unknown } } : {})
    }
}

/** Null when nothing was tried yet. */
function pushState(push: NoticePush | undefined): NonNullable<NoticeSessionView['release']> | null {
    if (!push) return null
    if (push.sentAt !== undefined) return { state: 'sent', at: push.sentAt }
    if (push.leftAt !== undefined) return { state: push.unconfirmed ? 'unknown' : 'left', at: push.leftAt }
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
        // its own Mac says how it stands, below
        if (session.runsOn && Object.entries(notice.delivered ?? {}).some(([id, mac]) => noticeGoesTo(notice, id) && mac.rows.some((entry) => entry.sessionId === session.id))) continue
        if (!wasReached(notice, session.id) && !typedFromHere(notice, session, macs)) continue
        if (!record && (status !== 'active' || !targetMatches(notice.target, session))) continue
        const row: NoticeSessionView = { sessionId: session.id, name: session.name, workspaceName: session.workspaceName, state: 'pending' }
        const push = pushState(record)
        if (push?.state === 'left' || push?.state === 'unknown') {
            // Asking the API for notices says nothing about submission in the terminal.
            row.state = push.state
            row.at = push.at
            if (record?.readAt !== undefined) row.readAt = record.readAt
        } else if (record?.readAt !== undefined) {
            row.state = 'read'
            row.at = record.readAt
            row.readAt = record.readAt
            if (record.sentAt !== undefined) row.sentAt = record.sentAt
        } else if (push && push.state !== 'pending') {
            row.state = push.state
            row.at = push.at
            if (record?.sentAt !== undefined) row.sentAt = record.sentAt
        } else if (notice.reached?.includes(session.id)) {
            row.state = 'sent'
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
    for (const [id, mac] of Object.entries(notice.delivered ?? {})) {
        if (!noticeGoesTo(notice, id)) continue
        for (const row of mac.rows) if (!rows.some((kept) => kept.sessionId === row.sessionId)) rows.push({ ...row, mac: mac.name })
    }
    if (!notice.origin && status === 'active') {
        for (const session of sessions) {
            if (!session.runsOn || !targetMatches(notice.target, session) || rows.some((row) => row.sessionId === session.id)) continue
            const mac = runsOnMac(session, macs)
            if (!mac || mac.outside || !noticeMacWanted(notice, mac)) continue
            const has = mac.id !== null && notice.delivered?.[mac.id]?.version === notice.updatedAt
            rows.push({ sessionId: session.id, name: session.name, workspaceName: session.workspaceName, state: 'pending', reason: has ? 'not_shown_there' : 'other_mac', mac: mac.name })
        }
    }
    return {
        id: notice.id,
        text: notice.text,
        requestReply: notice.requestReply === true,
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

/** The line was typed once, even if submission could not be confirmed. */
export const typedLine = (record: NoticeSessionRecord | undefined): boolean => record?.sentAt !== undefined || record?.leftAt !== undefined

/** The line went into that session already, as far as this Mac knows. */
export const wasReached = (notice: Pick<Notice, 'sessions' | 'reached'>, sessionId: string): boolean =>
    typedLine(notice.sessions[sessionId]) || !!notice.reached?.includes(sessionId)

/**
 * The sessions the line went into, from this Mac or from another that said so: no Mac types it there again. At most as
 * many as a Mac takes, and the open ones (they have a record; a closed one is only named) are never the ones left out.
 */
export function reachedSessions(notice: Notice): string[] {
    const open = Object.keys(notice.sessions).filter((id) => typedLine(notice.sessions[id]))
    return [...new Set([...open, ...(notice.reached ?? []).toReversed()])].slice(0, REACHED_MAX)
}

/** What another Mac named (`reachedSessions`: the open ones first) and what was known here, oldest first as it is kept: too many, the oldest go. */
function takeReached(named: readonly string[], known: readonly string[]): string[] {
    return [...new Set([...named, ...known.toReversed()])].slice(0, REACHED_MAX).reverse()
}

function macViews(notice: Notice, macs: readonly NoticeMac[], active: boolean): NoticeMacView[] {
    const views: NoticeMacView[] = []
    const pending = (mac?: NoticeMac): NoticeMacView['state'] => {
        if (mac?.apiOff) return `api_off_${mac.apiOff}`
        if (active && notice.requestReply && mac?.needsReplyUpdate) return 'needs_update'
        return 'waiting'
    }
    for (const [id, mac] of Object.entries(notice.delivered ?? {})) {
        if (!noticeMacWanted(notice, { id })) continue
        const now = macs.find((entry) => entry.id === id)
        if (now?.outside && active) continue
        views.push({ name: mac.name, state: mac.version === notice.updatedAt ? 'sent' : pending(now) })
    }
    if (!active) return views
    for (const mac of macs) {
        if (mac.outside || !noticeMacWanted(notice, mac) || (mac.id !== null && notice.delivered?.[mac.id])) continue
        views.push({ name: mac.name, state: mac.takes === 'older' && !mac.apiOff ? 'older' : pending(mac) })
    }
    return views
}

/** The Mac a notice was made on; `former`: ids it had before (its list of Macs was lost), under which copies may be kept. */
export interface NoticeOrigin {
    id: string
    name: string
    former: string[]
}

/** A notice as the Mac it was made on sends it to another; `reached`: sessions the line went into already. */
export interface NoticeFromMac {
    id: string
    requestReply?: boolean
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

/** Copies of other Macs' notices: apart from this Mac's own, which an older app would read them as and type. */
export const NOTICE_COPIES_KEY = 'noticeCopies'
const NOTICE_ORIGIN_IDS_KEY = 'noticeOriginIds'
const ORIGIN_IDS_MAX = 8
/** Also the longest list of sessions another Mac takes with a notice: a longer one is refused, release and all. */
export const REACHED_MAX = 1_000
/** A copy ended here alone, or dropped by its Mac, is kept this long: sent again, it must not start over. */
const NOTICE_STOPPED_KEPT_MS = 60 * 24 * 60 * 60_000

const madeBy = (notice: Notice, origin: NoticeOrigin): boolean => !!notice.origin && [origin.id, ...origin.former].includes(notice.origin.id)

/** The record goes and the fact stays: a session that shows here again is not typed into again. */
function dropRecord(notice: Notice, sessionId: string): void {
    if ((notice.macs !== undefined || notice.origin) && typedLine(notice.sessions[sessionId]) && !notice.reached?.includes(sessionId)) {
        notice.reached = [...(notice.reached ?? []), sessionId].slice(-REACHED_MAX)
    }
    delete notice.sessions[sessionId]
}

export interface NoticePatch {
    fromWindow?: boolean
    requestReply?: boolean
    text?: string
    target?: NoticeTarget
    until?: string | null
    macs?: NoticeMacs
    macsChosen?: boolean
}

/**
 * Session notices (decision 0025): what the person wants every target session to know for a while («today, use the
 * work account»). Kept in electron-store with each target session's record — pushed when, left in the box, waiting
 * why, read when — so a restart never types one twice. Announced with `onChange`; main broadcasts it to the windows
 * and pokes the delivery.
 */
export class NoticeStore {
    /** Read from the file once: only this class writes them, and the delivery looks every few seconds. */
    private kept: Notice[] | null = null

    constructor(
        private readonly store: RelationStore,
        private readonly onChange: (notices: Notice[]) => void = () => {}
    ) {}

    list(): Notice[] {
        return this.all().filter((notice) => notice.droppedAt === undefined)
    }

    get(id: string): Notice | null {
        return this.list().find((n) => n.id === id) ?? null
    }

    /** Null when the list is full (NOTICES_MAX). */
    create(input: { text: string; requestReply?: boolean; target: NoticeTarget; until: string | null; client: string; createdBy?: string; fromWindow?: boolean; macs?: NoticeMacs; macsChosen?: boolean }, now = Date.now()): Notice | null {
        const all = this.all()
        if (this.list().length >= NOTICES_MAX) return null
        const notice: Notice = {
            id: randomUUID(),
            text: input.text,
            ...(input.requestReply ? { requestReply: true } : {}),
            target: input.target,
            until: input.until,
            createdAt: now,
            updatedAt: now,
            client: input.client,
            ...(input.fromWindow ? { windowVersion: now } : {}),
            ...(input.createdBy ? { createdBy: input.createdBy } : {}),
            ...(input.macs ? { macs: input.macs } : {}),
            ...(input.macsChosen ? { macsChosen: true as const } : {}),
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
            if (patch.requestReply !== undefined) notice.requestReply = patch.requestReply
            if (patch.text !== undefined) notice.text = patch.text
            if (patch.target !== undefined) notice.target = patch.target
            if (patch.until !== undefined) notice.until = patch.until
            if (patch.macs !== undefined) notice.macs = patch.macs
            if (patch.macsChosen) notice.macsChosen = true
            const next = Math.max(now, notice.updatedAt + 1)
            if (patch.fromWindow && notice.windowVersion === notice.updatedAt) notice.windowVersion = next
            notice.updatedAt = next
            return true
        })
    }

    /**
     * Ends it now. `to`: sessions that get the release line; `here`: those of them this Mac types it into (default all);
     * `text`: what that line says. Released once.
     */
    release(id: string, input: { to: string[]; here?: string[]; text?: string; fromWindow?: boolean }, now = Date.now()): Notice | null | 'already' {
        const notice = this.get(id)
        if (!notice) return null
        if (notice.releasedAt !== undefined) return 'already'
        return this.change(id, (n) => {
            n.releasedAt = now
            const next = Math.max(now, n.updatedAt + 1)
            if (input.fromWindow && n.windowVersion === n.updatedAt) n.windowVersion = next
            n.updatedAt = next
            if (input.text?.trim()) n.releaseText = input.text.trim()
            if (input.to.length) n.releaseTo = input.to
            for (const sessionId of input.here ?? input.to) n.sessions[sessionId] = { ...(n.sessions[sessionId] ?? {}), release: {} }
            return true
        })
    }

    remove(id: string): boolean {
        const all = this.all()
        const next = all.filter((n) => n.id !== id)
        if (next.length === all.length) return false
        this.save(next)
        return true
    }

    /** Another Mac took this version, and says how its sessions stand. */
    noteDelivered(id: string, macId: string, delivered: NoticeDelivered): void {
        this.change(id, (notice) => {
            if (JSON.stringify(notice.delivered?.[macId]) === JSON.stringify(delivered)) return false
            notice.delivered = { ...notice.delivered, [macId]: delivered }
            // kept as this Mac's own record too: it outlives the row there, and an older app here reads it
            for (const row of delivered.rows) {
                if (wasReached(notice, row.sessionId)) continue
                const record = notice.sessions[row.sessionId] ?? {}
                if ((row.state === 'left' || row.state === 'unknown') && row.at !== undefined) {
                    notice.sessions[row.sessionId] = { ...record, leftAt: row.at, ...(row.state === 'unknown' ? { unconfirmed: true } : {}) }
                } else if (row.sentAt !== undefined) {
                    notice.sessions[row.sessionId] = { ...record, sentAt: row.sentAt }
                }
            }
            return true
        })
    }

    /** That Mac's app has no route for notices after all: nothing of it was taken there. */
    forgetDelivered(id: string, macId: string): void {
        this.change(id, (notice) => {
            if (!notice.delivered?.[macId]) return false
            delete notice.delivered[macId]
            return true
        })
    }

    /** Copies made on that Mac which it no longer has, or no longer means for this one, go. */
    keepCopies(origin: NoticeOrigin, keep: ReadonlySet<string>, now = Date.now()): Notice[] {
        const copies = this.list().filter((notice) => madeBy(notice, origin))
        const going = copies.filter((notice) => !keep.has(notice.id))
        for (const notice of going) notice.droppedAt = now
        if (going.length) this.save(this.all())
        return copies.filter((notice) => keep.has(notice.id))
    }

    /** A copy of that Mac's notice is or was here. */
    hadCopy(id: string, origin: NoticeOrigin): boolean {
        return this.all().some((notice) => notice.id === id && madeBy(notice, origin))
    }

    /** Copies of the Macs this one shares nothing with any more go (decision 0035); one that comes back sends its own again. */
    dropCopiesFrom(gone: (macId: string) => boolean, now = Date.now()): void {
        // a released one stays: its last line may still be on its way into a session here
        const going = this.list().filter((notice) => notice.origin && notice.releasedAt === undefined && gone(notice.origin.id))
        if (!going.length) return
        for (const notice of going) notice.droppedAt = now
        this.save(this.all())
    }

    /**
     * Takes a notice made on another Mac, or a newer version of it. Sent again it changes nothing, so a lost answer costs
     * nothing. A session the line went into already, from whichever Mac, counts as reached here.
     */
    receive(sent: NoticeFromMac, origin: NoticeOrigin, ownSessions: ReadonlySet<string>): 'taken' | 'full' | 'not_yours' {
        const all = this.all()
        const kept = all.find((n) => n.id === sent.id)
        if (kept && !madeBy(kept, origin)) return 'not_yours'
        if (kept && kept.droppedAt === undefined && kept.updatedAt >= sent.updatedAt) return 'taken'
        if ((!kept || kept.droppedAt !== undefined) && this.list().length >= NOTICES_MAX) return 'full'
        const { releaseTo, ...content } = sent
        const sessions = { ...(kept?.sessions ?? {}) }
        const toTell = (releaseTo ?? []).filter((id) => ownSessions.has(id))
        for (const id of toTell) sessions[id] = { ...sessions[id], release: sessions[id]?.release ?? {} }
        const notice: Notice = {
            ...content, client: origin.name, origin: { id: origin.id, name: origin.name }, sessions,
            reached: takeReached(sent.reached, kept?.reached ?? []),
            ...(kept?.stoppedHere ? { stoppedHere: kept.stoppedHere } : {}), ...(toTell.length ? { releaseTo: toTell } : {})
        }
        this.save([notice, ...all.filter((n) => n.id !== sent.id)])
        return 'taken'
    }

    /** This Mac's id among the Macs, and the ones it had before. */
    originIds(id: string): string[] {
        const stored = this.store.get(NOTICE_ORIGIN_IDS_KEY)
        const known = Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : []
        if (known[0] !== id) this.store.set(NOTICE_ORIGIN_IDS_KEY, [id, ...known.filter((entry) => entry !== id)].slice(0, ORIGIN_IDS_MAX))
        return known.filter((entry) => entry !== id)
    }

    /** Ends a copy on this Mac alone; the other Macs, and the one it was made on, go on. */
    stopHere(id: string, now = Date.now()): void {
        this.change(id, (notice) => {
            if (!notice.origin || notice.stoppedHere !== undefined) return false
            notice.stoppedHere = now
            return true
        })
    }

    noteSent(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'notice', { sentAt: now })
    }

    noteLeft(id: string, sessionId: string, now = Date.now()): void {
        this.notePush(id, sessionId, 'notice', { leftAt: now })
    }

    resolveLeft(id: string, sessionId: string, leftAt: number, outcome: 'sent' | 'unknown', now: number): void {
        this.change(id, notice => {
            const record = notice.sessions[sessionId]
            if (record?.leftAt !== leftAt || record.unconfirmed || record.sentAt !== undefined) return false
            if (outcome === 'unknown') record.unconfirmed = true
            else {
                delete record.leftAt
                record.sentAt = now
            }
            return true
        })
    }

    noteUnknown(id: string, sessionId: string, which: 'notice' | 'release', now = Date.now()): void {
        this.notePush(id, sessionId, which, { leftAt: now, unconfirmed: true })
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
                dropRecord(notice, sessionId)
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
            const ended = notice.releasedAt ?? (notice.until !== null && !noticeActive({ until: notice.until }, now) ? endOfDay(notice.until) : undefined)
            const setAside = notice.droppedAt ?? notice.stoppedHere
            // a copy goes when its own Mac says so: dropped earlier, an answer that was lost would bring its release again
            const endedAt = ended !== undefined && notice.origin ? ended + NOTICE_STOPPED_KEPT_MS : ended ?? (setAside !== undefined ? setAside + NOTICE_STOPPED_KEPT_MS : undefined)
            if (endedAt !== undefined && now.getTime() - endedAt > NOTICE_ENDED_RETENTION_MS) {
                changed = true
                return false
            }
            for (const sessionId of Object.keys(notice.sessions)) {
                if (existingSessionIds.has(sessionId)) continue
                dropRecord(notice, sessionId)
                changed = true
            }
            return true
        })
        if (changed) this.save(kept)
    }

    /** A line already typed keeps its record: nothing written later replaces it. */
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
                delete record.unconfirmed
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
        this.kept ??= [this.store.get(NOTICES_KEY), this.store.get(NOTICE_COPIES_KEY)]
            .flatMap((stored) => (Array.isArray(stored) ? (stored as unknown[]) : []))
            .filter(isNotice)
            .map((n) => ({ ...n, sessions: isRecord(n.sessions) ? { ...n.sessions } : {} }))
        return this.kept.sort((a, b) => b.createdAt - a.createdAt)
    }

    private save(next: Notice[]): void {
        const hadCopies = this.kept?.some((notice) => notice.origin)
        this.kept = next
        this.store.set(NOTICES_KEY, next.filter((notice) => !notice.origin))
        if (hadCopies || next.some((notice) => notice.origin)) this.store.set(NOTICE_COPIES_KEY, next.filter((notice) => notice.origin))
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
