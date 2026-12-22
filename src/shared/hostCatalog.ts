/**
 * Another Mac's session list as this Mac keeps it (decision 0030): one copy per Remote host that runs CLI Manager, read
 * from that Mac's Control API, kept when it stops answering. Pure — main reads and saves it, the windows draw it.
 */

export const HOST_CATALOG_POLL_MS = 10_000
export const HOST_CATALOG_CHANNEL = 'host-catalog-changed'

/** A row the host gave: what a list line needs, nothing more (no memo, no path, no token). */
export interface HostCatalogRow {
    id: string
    name: string
    workspaceName: string
    sessionFolder: string | null
    role: string | null
    tags: string[]
    /** The session that opened it on the host, when the host knows. */
    openedBy: string | null
    /** Another Mac opened it there (0024 slice 3a) — that Mac's name. */
    from: string | null
    state: 'busy' | 'idle' | 'starting' | 'exited'
    awaitingInput: boolean
    /** Masked on the host and again here. '' when none (a host older than the `catalog` view gives none). */
    lastLine: string
    /** When it last printed, ms since epoch; 0 = unknown. */
    lastOutputAt: number
    bot: string | null
}

/** Decision 0030 slice 5: a «gone» mark kept this long by its owner, then dropped (`purgedUpTo` says how far). */
export const HOST_CATALOG_TOMBSTONE_MS = 7 * 24 * 60 * 60 * 1000
/** A Mac nobody has heard from in this long (by its own clock) is forgotten with its rows. */
export const HOST_CATALOG_FORGET_MAC_MS = 30 * 24 * 60 * 60 * 1000
/** A Mac this Mac does not list counts as unreachable when its pulse has not gone up for this long. */
export const HOST_CATALOG_FORWARD_STALE_MS = 60_000
/** A Mac's pulse goes up at most this often when nothing of its own changed. */
export const HOST_CATALOG_PULSE_MS = 5_000
/** Another Mac asked within this long: someone looks, so this Mac keeps asking its own hosts too. */
export const HOST_CATALOG_ASKED_MS = 30_000
/** An owner drops its old «gone» marks at most this often (and then gives its live rows newer versions). */
export const HOST_CATALOG_PURGE_EVERY_MS = 24 * 60 * 60 * 1000
/** Nobody looks: this Mac still checks in with its hosts this often, marked «resting». */
export const HOST_CATALOG_RESTING_ASK_MS = 5 * 60_000
/** A resting Mac counts as unreachable only after this long without its pulse going up. */
export const HOST_CATALOG_RESTING_STALE_MS = 11 * 60_000

/** One Mac as the catalog passes it on: its pulse (its counter when it last answered) and its own clock then. */
export interface CatalogMac {
    id: string
    name: string
    pulse: number
    /** The Mac's own clock when it last answered anyone — the «as of» every Mac shows for it. */
    answeredAt: number
    /** Its «gone» marks up to this version are dropped — and every live row of it is newer than this. */
    purgedUpTo: number
    /** No window of it shows: it only checks in every few minutes. */
    resting?: boolean
    /** Ids this Mac used before (a lost or restored store): the others forget them. */
    formerIds?: string[]
}

/** A session row as Macs pass it on: keyed by (owner, id), versioned by its owner — or a «gone» mark. */
export type CatalogRecord =
    | (HostCatalogRow & { owner: string; version: number })
    | { owner: string; id: string; version: number; deleted: true; at: number }

export interface HostCatalogCopy {
    /** When the host last answered with this list (ms since epoch). */
    readAt: number
    sessions: HostCatalogRow[]
}

/** How one host stands for this Mac, as the windows show it. */
export interface HostReachView {
    /** The Remote hosts entry's id, or `mac:<id>` for a Mac this Mac knows only through another (slice 5). */
    hostId: string
    /** The ssh destination; '' for a Mac this Mac does not list. */
    target: string
    name: string
    /** Known only through another Mac: its rows are passed on, this Mac does not reach it itself. */
    passedOn?: true
    /** Neither its daemon nor its Control API answered on the last look. */
    unreachable: boolean
    /** While unreachable: the last time it answered (ms since epoch), or null when it never did. Null while it answers. */
    asOf: number | null
    /** Its sessions this Mac has no session for: list rows, read only. */
    rows: HostCatalogRow[]
    /** Sessions here that run in that host's daemon (0024): the ones its being unreachable greys out. */
    sessionIds: string[]
}

export interface HostCatalogState {
    hosts: HostReachView[]
}

const ID = /^[A-Za-z0-9-]{1,64}$/
const MAX_ROWS = 500
const MAX_TEXT = 300
const MAX_TAGS = 16
const STATES = new Set<HostCatalogRow['state']>(['busy', 'idle', 'starting', 'exited'])

function text(value: unknown, max = MAX_TEXT): string | null {
    if (typeof value !== 'string') return null
    const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    return flat ? flat.slice(0, max) : null
}

/**
 * A host's answer as rows, whatever its version: the `catalog` view, or the full session records an older host gives
 * for the same path (it ignores the view). Rows that do not read are dropped, not guessed; `mask` runs on each last line.
 */
export function readHostCatalogRows(value: unknown, mask: (line: string) => string = (line) => line): HostCatalogRow[] {
    if (!Array.isArray(value)) return []
    const rows: HostCatalogRow[] = []
    const seen = new Set<string>()
    for (const raw of value) {
        if (rows.length >= MAX_ROWS) break
        if (!raw || typeof raw !== 'object') continue
        const row = raw as Record<string, unknown>
        const id = typeof row.id === 'string' && ID.test(row.id) ? row.id : null
        const name = text(row.name)
        if (!id || !name || seen.has(id)) continue
        // a session that runs on yet another Mac is that Mac's to list
        if (row.remote !== undefined && row.remote !== null) continue
        seen.add(id)
        const folder = row.sessionFolder
        const sessionFolder = typeof folder === 'string'
            ? text(folder)
            : folder && typeof folder === 'object' ? text((folder as Record<string, unknown>).name) : null
        const state = STATES.has(row.state as HostCatalogRow['state']) ? (row.state as HostCatalogRow['state']) : 'idle'
        const line = text(row.lastLine, MAX_TEXT)
        const at = typeof row.lastOutputAt === 'number' && Number.isFinite(row.lastOutputAt) && row.lastOutputAt > 0 ? row.lastOutputAt : 0
        rows.push({
            id,
            name,
            workspaceName: text(row.workspaceName) ?? '',
            sessionFolder,
            role: text(row.role, 32),
            tags: Array.isArray(row.tags) ? row.tags.map((tag) => text(tag, 32)).filter((tag): tag is string => !!tag).slice(0, MAX_TAGS) : [],
            openedBy: typeof row.openedBy === 'string' && ID.test(row.openedBy) ? row.openedBy : null,
            from: text(row.from, 64),
            state,
            awaitingInput: row.awaitingInput === true,
            lastLine: line ? mask(line) : '',
            lastOutputAt: at,
            bot: text(row.bot, 64)
        })
    }
    return rows
}

/** A copy read back from disk; null when it is not one (then there is no copy). */
export function readHostCatalogCopy(value: unknown, mask?: (line: string) => string): HostCatalogCopy | null {
    if (!value || typeof value !== 'object') return null
    const copy = value as Record<string, unknown>
    if (typeof copy.readAt !== 'number' || !Number.isFinite(copy.readAt) || copy.readAt <= 0) return null
    return { readAt: copy.readAt, sessions: readHostCatalogRows(copy.sessions, mask) }
}

/**
 * The rows a host's copy adds to this Mac's list: its sessions with no session here (held by its app, or opened there
 * by a third Mac), not one the person closed here, not a bot (the Bots section shows those).
 */
export function catalogOnlyRows(copy: HostCatalogCopy | null, hereIds: ReadonlySet<string>, dismissed: readonly string[] = []): HostCatalogRow[] {
    if (!copy) return []
    const closed = new Set(dismissed)
    return copy.sessions.filter((row) => !hereIds.has(row.id) && !closed.has(row.id) && !row.bot)
}

/**
 * Whether a host counts as unreachable after a look: neither its daemon nor its Control API answered. A daemon that is
 * off (the host's switch) or too old is not «unreachable» while the API answers, and an API that was not asked (no
 * window showing) leaves the call to the daemon.
 */
export function hostUnreachable(daemon: 'ok' | 'down' | 'unsupported' | 'unknown', catalog: 'ok' | 'down' | 'unknown'): boolean {
    if (daemon === 'ok' || catalog === 'ok') return false
    if (daemon === 'down') return true
    // a daemon not asked yet (the first look still under way): not a verdict
    return daemon === 'unsupported' && catalog === 'down'
}

const DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(at: number): number {
    const day = new Date(at)
    day.setHours(0, 0, 0, 0)
    return day.getTime()
}

/**
 * When a copy was read, as an «as of» says it (Orca's rule): the time alone today, «yesterday, <time>», the weekday
 * within a week, then the date.
 */
export function asOfWords(at: number, now: number = Date.now(), locale?: string): string {
    // rounded so a day with a clock change still counts as one
    const daysAgo = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS)
    const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at)
    if (daysAgo <= 0) return time
    if (daysAgo === 1) return `yesterday, ${time}`
    if (daysAgo < 7) return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(at)
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(at)
}

/** «Can't reach MacBook · as of 9:04 PM» — one wording for rows, bands and tooltips. */
export function cannotReachWords(hostName: string, asOf: number | null, now: number = Date.now(), locale?: string): string {
    return asOf === null ? `Can't reach ${hostName}` : `Can't reach ${hostName} · as of ${asOfWords(asOf, now, locale)}`
}
