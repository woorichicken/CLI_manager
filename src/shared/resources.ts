/** What this Mac's computing resources were, when, and who used them (decision 0038). Times are ms since 1970, sizes bytes. */

export type ResourceUserKind = 'session' | 'app' | 'program' | 'macos' | 'rest'
export type MemoryPressure = 'normal' | 'warning' | 'critical'
export type ResourceStatus = 'ok' | 'memory-short' | 'disk-low'

export const RESOURCE_RANGES = { '1h': 3_600_000, '6h': 6 * 3_600_000, '24h': 24 * 3_600_000, '7d': 7 * 24 * 3_600_000 } as const
export type ResourceRange = keyof typeof RESOURCE_RANGES

/** Below this much free disk macOS itself starts to fail (no room to move memory to). */
export const LOW_DISK_BYTES = 10 * 1000 ** 3

export interface ResourceTotals {
    at: number
    /** Share of all cores, 0–100. */
    cpuPercent: number
    cores: number
    memory: {
        totalBytes: number
        /** The RAM programs and macOS take, and what was moved to disk: it can be more than the Mac has. */
        inUseBytes: number
        compressedBytes: number
        movedToDiskBytes: number
        pressure: MemoryPressure
    }
    disk: { freeBytes: number; totalBytes: number }
}

/**
 * `recent`: another user's program, measured within the ten minutes before. `at-least`: one whose memory outside RAM is
 * unknown — the real number is this or more.
 */
export type MemoryKnown = 'exact' | 'recent' | 'at-least'

export interface ResourceUser {
    kind: ResourceUserKind
    /** The session's id, or the program's name. */
    key: string
    name: string
    /** Sessions: the workspace it was in. */
    workspace?: string
    /** Sessions: the programs in it, most memory first — «claude, node ×6». */
    programs?: string
    /** 0: it ended within that stretch. */
    processes: number
    /** Percent of one core, as Activity Monitor and top count it (212 = a little over two cores); null: not measured yet. */
    cpuPercent: number | null
    cpuPeakPercent: number | null
    /** null: macOS does not tell. */
    memoryBytes: number | null
    /** The highest in that stretch. */
    memoryPeakBytes: number | null
    memoryKnown: MemoryKnown
    /** Change since `grewSince`; null when either end is not known exactly. */
    grewBytes: number | null
}

export type ResourceEventKind = 'sessions-opened' | 'sessions-ended' | 'app-started' | 'recording-stopped' | 'recording-resumed' | 'memory-pressure' | 'disk-drop' | 'macos-memory-report'

export interface ResourceEvent {
    at: number
    /** The end of what happened, when it took a while. */
    until?: number
    kind: ResourceEventKind
    title: string
    detail: string
    severe: boolean
}

/** Why nothing was recorded for a stretch. */
export type ResourceGapWhy = 'app-closed' | 'recording-off' | 'recorder-failed' | 'asleep-or-paused' | 'before-first-record'

export type RecordingState = 'on' | 'off' | 'starting' | 'disk-full' | 'failed' | 'unavailable'

export interface RecordingInfo {
    state: RecordingState
    /** The oldest moment kept. */
    since: number | null
    sizeBytes: number
    keepDays: number
}

export interface ResourcesNow {
    mac: string
    recording: RecordingInfo
    status: ResourceStatus
    now: ResourceTotals | null
    /** Each core's share over the same stretch as `now.cpuPercent`, 0–100; null on the first reading and without one. */
    corePercents: number[] | null
    /**
     * The sessions that run on this Mac, at the moment of `now`. `waiting` is for the person. `unseen`: those CLI Manager
     * here has no screen of (such as one another Mac opened) — whether they work or wait is not known.
     */
    sessions: { count: number; agents: number; working: number; waiting: number; unseen: number; memoryBytes: number }
}

export interface ResourcePoint {
    /** The start of the stretch this point stands for. */
    at: number
    /** The moment inside it with the busiest CPU: the one to ask `/v1/resources/at` about. */
    busiestAt: number | null
    /** null everywhere: nothing was recorded then (the Mac slept, or CLI Manager was closed). */
    cpuPercent: number | null
    cpuPeakPercent: number | null
    inUseBytes: number | null
    movedToDiskBytes: number | null
    /** The highest in the stretch; a point's other numbers are averages. */
    movedToDiskPeakBytes: number | null
    pressure: MemoryPressure | null
    /** The lowest in the stretch. */
    diskFreeBytes: number | null
}

export interface ResourceHistoryView {
    mac: string
    from: number
    to: number
    stepMs: number
    memoryTotalBytes: number | null
    points: ResourcePoint[]
    events: ResourceEvent[]
    /** Stretches over two minutes with nothing recorded. */
    gaps: Array<{ from: number; to: number; why: ResourceGapWhy }>
    recording: RecordingInfo
}

export interface ResourcesAtView {
    mac: string
    asked: number
    /** The recorded moment nearest before `asked`; null: nothing was recorded then. */
    at: number | null
    /** What `grewBytes` compares with: an hour before, or the earliest record when that is later. */
    grewSince: number | null
    totals: Omit<ResourceTotals, 'cores'> | null
    /** Largest growth first; at most the number asked for, of `usersTotal`. */
    users: ResourceUser[]
    usersTotal: number
}

/** One Mac's answer to the window, or why there is none. */
export type ResourceAnswer<T> = { ok: true; value: T } | { ok: false; message: string }

export function resourceStatus(totals: ResourceTotals | null): ResourceStatus {
    if (!totals) return 'ok'
    if (totals.memory.pressure !== 'normal') return 'memory-short'
    return totals.disk.freeBytes < LOW_DISK_BYTES ? 'disk-low' : 'ok'
}

const GIB = 1024 ** 3
const MIB = 1024 ** 2

/** Memory in binary units, as Activity Monitor and About This Mac print it. */
export function memoryWords(bytes: number): string {
    const size = Math.abs(bytes)
    const words = size >= 100 * GIB ? `${Math.round(size / GIB)} GB` : size >= 0.05 * GIB ? `${(size / GIB).toFixed(1)} GB` : `${Math.round(size / MIB)} MB`
    return bytes < 0 ? `−${words}` : words
}

/** Disk space in decimal units, as Finder prints it. */
export function diskWords(bytes: number): string {
    const gb = bytes / 1000 ** 3
    if (gb >= 1000) return `${(gb / 1000).toFixed(1)} TB`
    return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`
}
