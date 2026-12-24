import { readdirSync, readFileSync, statSync } from 'fs'
import { cpus, uptime } from 'os'
import { join } from 'path'
import {
    resourceStatus,
    type RecordingInfo,
    type RecordingState,
    type ResourceHistoryView,
    type ResourcesAtView,
    type ResourcesNow,
    type ResourceTotals,
    type ResourceUser,
    type ResourceUserKind
} from '../../shared/resources'
import type { SystemRow } from './condense'
import { condenseSystem, leastKnown } from './condense'
import type { HelperTick, SystemReading } from './helperLines'
import { cpuUsageBetween, type CpuTimes } from '../systemMonitorInfo'
import { eventsOf, gapsOf, pointsOf, pressureOf, type RecordingMark, type StopReason } from './history'
import { memoryReportTime, readMemoryReport } from './memoryReport'
import { OTHERS_EVERY, ResourceHelper, TICK_MS } from './ResourceHelper'
import { KEEP_DAYS, MIN_FREE_DISK_BYTES, ResourceLog, type UsersAt } from './ResourceLog'
import { ResourceTally, type TallyRow, type TallySession } from './ResourceTally'

const MINUTE_MS = 60_000
const SESSION_KEY = 'session:'
const HOUR_MS = 60 * MINUTE_MS
const TIDY_EVERY_MS = HOUR_MS
const OPEN_RETRY_MS = MINUTE_MS
/** A helper that kept ending is left alone this long. */
const GIVEN_UP_RETRY_MS = 30 * MINUTE_MS
/** Programs smaller than both go into «Everything else»; sessions are always named. */
const NAMED_MEMORY_KB = 50 * 1024
const NAMED_CPU_PERCENT = 2
export const REST_NAME = 'Everything else'
export const MEMORY_REPORTS_DIR = '/Library/Logs/DiagnosticReports'
const MEMORY_REPORT_MAX_BYTES = 16 * 1024 * 1024
export const POINTS_DEFAULT = 240
export const POINTS_MAX = 1000
/** A record this much older than the moment asked for is another moment. */
const NEAR_MS = 3 * MINUTE_MS

type SessionActivity = Pick<ResourcesNow['sessions'], 'working' | 'waiting' | 'unseen'>
const NO_ACTIVITY: SessionActivity = { working: 0, waiting: 0, unseen: 0 }

export interface ResourceHistoryOptions {
    dir: string
    /** The built helper, or null when this build has none. */
    helperPath: string | null
    enabled: () => boolean
    macName: () => string
    /** Each terminal's shell pid → its session, as they are now. Asked on every tick. */
    sessions: () => Map<number, TallySession>
    /** The sessions the app had when it started: their terminals coming up are not «opened». */
    knownAtStart: () => string[]
    /** How many of these sessions work and how many wait for the person. Asked on every tick. */
    activity?: (ids: ReadonlySet<string>) => SessionActivity
    coreTimes?: () => CpuTimes[]
    bootedAt?: () => number
    reportsDir?: string
    tickMs?: number
    footprintsEvery?: number
    now?: () => number
}

/**
 * Records what this Mac's resources are and who uses them, all the time CLI Manager runs (decision 0038), and answers
 * what they were at a moment. Everything stays on this Mac.
 */
export class ResourceHistory {
    private readonly log: ResourceLog
    private readonly tally = new ResourceTally()
    private readonly tickMs: number
    private readonly now: () => number
    private helper: ResourceHelper | null = null
    private state: RecordingState = 'off'
    private latest: SystemReading | null = null
    private latestRows: TallyRow[] = []
    /** The sessions whose shell runs, as of the last tick. */
    private open = new Set<string>()
    private activity = NO_ACTIVITY
    private corePercents: number[] | null = null
    private coresBefore: CpuTimes[] | null = null
    /** Began, stopped, went on: the last one, written or not, and those not written yet. */
    private lastMark: RecordingMark | null = null
    private unwritten: RecordingMark[] = []
    private launched = false
    private minute: Array<SystemRow> = []
    private lastTickAt: number | null = null
    private live = new Map<string, TallySession>()
    private known = new Set<string>()
    private tidiedAt = 0
    private reportsSeenAt = -1
    /** Runs whether or not anything is recorded: what is a week old goes either way. */
    private expiry: ReturnType<typeof setInterval> | null = null
    private retry: ReturnType<typeof setTimeout> | null = null

    constructor(private readonly options: ResourceHistoryOptions) {
        this.log = new ResourceLog(options.dir)
        this.tickMs = options.tickMs ?? TICK_MS
        this.now = options.now ?? Date.now
    }

    get helperPid(): number | undefined {
        return this.helper?.pid
    }

    /** Starts or stops the recording as the setting says. What was recorded stays until it is a week old. */
    apply(): void {
        if (!this.expiry) {
            this.expiry = setInterval(() => this.expire(), TIDY_EVERY_MS)
            this.expiry.unref()
        }
        if (!this.launched) this.noteLaunch()
        if (!this.options.enabled()) {
            this.noteStop('off')
            this.halt()
            this.state = 'off'
            this.expire()
            return
        }
        if (this.helper) return
        if (!ResourceHelper.available(this.options.helperPath)) {
            this.state = 'unavailable'
            return
        }
        if (this.lastMark?.kind === 'stopped' && this.lastMark.why === 'off') this.note({ at: this.now(), kind: 'resumed', after: 'off' })
        try {
            this.log.open()
        } catch (error) {
            console.warn('[resources] no history can be kept now:', error)
            this.state = 'failed'
            this.tryAgainIn(OPEN_RETRY_MS)
            return
        }
        this.state = 'starting'
        // going on after a stop, the sessions of before are not «opened» again
        this.known = new Set([...this.known, ...this.options.knownAtStart()])
        this.helper = new ResourceHelper({
            path: this.options.helperPath, tickMs: this.tickMs, footprintsEvery: this.options.footprintsEvery,
            onTick: (tick) => this.take(tick),
            onEnd: (gaveUp) => (gaveUp ? this.giveUp() : this.pause())
        })
        this.helper.start()
    }

    /** Its last numbers are not «now» any more, and with no helper the log is tidied by the hour again (`expire`). */
    private giveUp(): void {
        console.warn('[resources] the helper kept ending; it is tried again later')
        this.noteStop('failed')
        this.halt()
        this.state = 'failed'
        this.tryAgainIn(GIVEN_UP_RETRY_MS)
    }

    private tryAgainIn(ms: number): void {
        if (this.retry) clearTimeout(this.retry)
        this.retry = setTimeout(() => {
            this.retry = null
            this.apply()
        }, ms)
        this.retry.unref()
    }

    stop(): void {
        if (this.expiry) clearInterval(this.expiry)
        this.expiry = null
        if (this.launched) this.noteStop('closed')
        this.halt()
    }

    /** With a recording the log is tidied as it is written. */
    private expire(): void {
        this.writeMarks()
        if (!this.helper) this.reading((log) => log.tidy(this.now()), undefined)
    }

    private halt(): void {
        if (this.retry) clearTimeout(this.retry)
        this.retry = null
        this.helper?.stop()
        this.helper = null
        this.pause()
        this.latest = null
        this.latestRows = []
        this.open.clear()
        this.activity = NO_ACTIVITY
        this.corePercents = null
        this.live.clear()
        this.log.close()
    }

    take(tick: HelperTick): void {
        const { system } = tick
        // asleep, or the clock was set: what was before cannot be compared with now
        if (this.lastTickAt !== null && (system.at - this.lastTickAt > this.tickMs * 3 || system.at <= this.lastTickAt)) this.pause()
        const listed = this.options.sessions()
        const stretch = this.tally.take(tick, listed)
        // the list can be a minute old: only those whose shell runs
        const sessions = new Map([...listed].filter(([pid]) => this.tally.runs(pid)))
        this.open = new Set([...sessions.values()].map((session) => session.id))
        if (this.lastTickAt !== null) this.minute.push(systemRow(system, system.at - this.lastTickAt))
        this.lastTickAt = system.at
        this.latest = system
        this.latestRows = this.tally.running
        this.activity = this.options.activity?.(this.open) ?? NO_ACTIVITY
        this.readCores()
        // switched on is noted then; a helper that ended runs again once it has read something
        if (this.lastMark?.kind === 'stopped' && this.lastMark.why === 'failed') this.note({ at: system.at, kind: 'resumed', after: 'failed' })
        else this.writeMarks()
        const roomy = system.diskFree >= MIN_FREE_DISK_BYTES
        this.write(() => {
            if (roomy) this.noteSessions(sessions, system.at)
            const whole = roomy && stretch !== null && this.minute.length > 0
            if (whole) {
                this.log.addMinute(condenseSystem(this.minute), kept(stretch.rows))
                this.minute = []
                this.noteReports()
            }
            return whole
        }, roomy)
        // also with a nearly full disk: what is a week old goes, which makes room
        if (stretch && system.at - this.tidiedAt > TIDY_EVERY_MS) this.tidy(system.at)
        if (!roomy) this.minute = []
    }

    /** Apart from the writing: minutes that are kept are not «failed» because the old ones could not be thinned. */
    private tidy(at: number): void {
        this.tidiedAt = at
        try {
            this.log.tidy(at)
        } catch (error) {
            console.warn('[resources] could not tidy the history; it is tried again in an hour:', error)
        }
    }

    /** Over the same stretch as the helper's own CPU number: from its last tick to this one. */
    private readCores(): void {
        const times = (this.options.coreTimes ?? (() => cpus().map((core) => core.times)))()
        this.corePercents = this.coresBefore && (cpuUsageBetween(this.coresBefore, times)?.perCore ?? null)
        this.coresBefore = times
    }

    /** `work` says whether it wrote a minute: after a failure only that shows that writing goes on. */
    private write(work: () => boolean, roomy: boolean): void {
        try {
            const wrote = work()
            this.state = !roomy ? 'disk-full' : this.state === 'failed' && !wrote ? 'failed' : 'on'
        } catch (error) {
            if (this.state !== 'failed') console.warn('[resources] could not write the history:', error)
            this.state = 'failed'
            this.minute = []
        }
    }

    private pause(): void {
        this.tally.pause()
        this.minute = []
        this.lastTickAt = null
        this.coresBefore = null
    }

    private noteLaunch(): void {
        this.launched = true
        const at = this.now()
        const { mark, lastRow } = this.reading((log) => ({ mark: log.marks().at(-1) ?? null, lastRow: log.lastAt() }), { mark: null, lastRow: null })
        const enabled = this.options.enabled()
        const lastSeen = Math.max(lastRow ?? 0, mark?.at ?? 0)
        // off all along, also while CLI Manager was closed
        if (!enabled && mark?.kind === 'stopped' && mark.why === 'off') {
            this.lastMark = mark
            return
        }
        this.note({ at, kind: 'started', afterRestart: lastSeen > 0 && (this.options.bootedAt ?? (() => Date.now() - uptime() * 1000))() > lastSeen })
        if (!enabled) this.note({ at, kind: 'stopped', why: 'off', sinceStart: true })
    }

    private noteStop(why: StopReason): void {
        const last = this.lastMark?.kind === 'stopped' ? this.lastMark.why : null
        // quit while it is off: still off
        if (last === why || (last === 'off' && why === 'closed')) return this.writeMarks()
        this.note({ at: this.now(), kind: 'stopped', why })
    }

    private note(mark: RecordingMark): void {
        this.lastMark = mark
        this.unwritten.push(mark)
        this.writeMarks()
    }

    /**
     * Also with a nearly full disk, where no minute is written: a mark is some hundred bytes, and without it a later empty
     * stretch is explained wrongly. One that could not be written waits for the next reading; a mark alone makes no file.
     */
    private writeMarks(): void {
        if (!this.unwritten.length || (!this.helper && !this.log.exists)) return
        try {
            this.log.open()
            while (this.unwritten.length) {
                const [mark] = this.unwritten
                this.log.addEvent(`${mark.kind}-${mark.kind === 'stopped' ? `${mark.why}-` : ''}${mark.at}`, mark)
                this.unwritten.shift()
            }
        } catch (error) {
            if (this.state !== 'failed') console.warn('[resources] could not write when the recording began or stopped:', error)
        } finally {
            if (!this.helper) this.log.close()
        }
    }

    private noteSessions(sessions: Map<number, TallySession>, at: number): void {
        const live = new Map([...sessions.values()].map((session) => [session.id, session]))
        // the terminal host tells of its shells late, and of all of them when CLI Manager starts: when the shell began says it
        const began = this.lastMark?.at ?? at
        const old = new Set([...sessions].filter(([pid]) => (this.tally.startOf(pid) ?? at) < began).map(([, session]) => session.id))
        for (const [id, session] of live) {
            if (!this.live.has(id) && !this.known.has(id) && !old.has(id)) this.log.addEvent(`opened-${id}-${at}`, { at, kind: 'opened', name: session.name })
            this.known.add(id)
        }
        for (const [id, session] of this.live) if (!live.has(id)) {
            this.log.addEvent(`ended-${id}-${at}`, { at, kind: 'ended', name: session.name })
            this.known.delete(id)
        }
        this.live = live
    }

    /** macOS's memory reports not taken yet; the folder is only listed when it changed. */
    private noteReports(): void {
        const dir = this.options.reportsDir ?? MEMORY_REPORTS_DIR
        try {
            const changed = statSync(dir).mtimeMs
            if (changed === this.reportsSeenAt) return
            this.reportsSeenAt = changed
            const oldest = this.now() - KEEP_DAYS * 24 * HOUR_MS
            for (const file of readdirSync(dir)) {
                const written = memoryReportTime(file)
                if (written === null || written < oldest || this.log.hasEvent(file)) continue
                const report = readMemoryReport(file, readSmall(join(dir, file)))
                if (report && report.at > oldest) this.log.addEvent(file, { kind: 'report', ...report })
            }
        } catch {
            this.reportsSeenAt = -1
        }
    }

    /** The log for reading, also while recording is off or paused; null when there is none. */
    private reading<T>(read: (log: ResourceLog) => T, none: T): T {
        if (!this.log.exists) return none
        try {
            this.log.open()
            return read(this.log)
        } catch (error) {
            console.warn('[resources] could not read the history:', error)
            return none
        } finally {
            if (!this.helper) this.log.close()
        }
    }

    recording(): RecordingInfo {
        const stored = this.state === 'unavailable' ? { since: null, sizeBytes: 0 } : this.reading((log) => ({ since: log.since(), sizeBytes: log.fileBytes() }), { since: null, sizeBytes: 0 })
        return { state: this.state, ...stored, keepDays: KEEP_DAYS }
    }

    current(): ResourcesNow {
        const now = this.latest && totalsOf(this.latest)
        // a program that a session left behind is still its own, but that session does not run
        const sessions = this.latestRows.filter((row) => row.kind === 'session' && this.open.has(row.key.slice(SESSION_KEY.length)))
        return {
            mac: this.options.macName(), recording: this.recording(), status: resourceStatus(now), now,
            corePercents: this.corePercents,
            sessions: { count: sessions.length, agents: sessions.filter((row) => row.agent).length, ...this.activity, memoryBytes: sessions.reduce((sum, row) => sum + row.memKB, 0) * 1024 }
        }
    }

    history({ from, to, points = POINTS_DEFAULT }: { from: number; to: number; points?: number }): ResourceHistoryView {
        const count = Math.max(1, Math.min(POINTS_MAX, Math.round(points)))
        // no finer than what is kept: a minute, and five of them for what is over a day old
        const stepMs = Math.max(this.tickMs * OTHERS_EVERY, Math.ceil((to - from) / count))
        const { rows, stored, marks, since } = this.reading((log) => ({ rows: log.system(from, to), stored: log.events(from, to), marks: log.marks(), since: log.since() }), { rows: [], stored: [], marks: [], since: null })
        const shown = this.withThisMinute(rows, to)
        const known = Math.min(to, this.now())
        return {
            mac: this.options.macName(), from, to, stepMs, memoryTotalBytes: this.latest?.memTotal ?? shown.at(-1)?.memTotal ?? null,
            points: pointsOf(shown, from, to, stepMs), events: eventsOf(shown, stored, this.now()),
            gaps: gapsOf(shown, from, Math.min(to, this.now() - MINUTE_MS), marks, since, known), recording: this.recording()
        }
    }

    /** The minute under way belongs to a history that reaches now. */
    private withThisMinute(rows: SystemRow[], to: number): SystemRow[] {
        if (!this.minute.length) return rows
        const current = condenseSystem(this.minute)
        return current.at - current.ms < to ? [...rows, current] : rows
    }

    at(asked: number, limit = 100): ResourcesAtView {
        const { found, before, first, system } = this.reading((log) => {
            const found = log.usersAt(asked, NEAR_MS)
            const hourBefore = found ? found.at - HOUR_MS : 0
            const before = found && (log.usersAt(hourBefore, NEAR_MS) ?? log.firstUsersFrom(hourBefore, found.at - found.ms))
            const started = found && before && log.marks().filter((mark) => mark.kind === 'started' && mark.at > before.at && mark.at <= found.at).at(-1)
            const first = started ? log.firstUsersFrom(started.at + 1, found.at) : null
            return { found, before, first, system: found ? log.system(found.at - found.ms, found.at).at(-1) ?? null : null }
        }, { found: null, before: null, first: null, system: null })
        const mac = this.options.macName()
        if (!found) return { mac, asked, at: null, grewSince: null, totals: null, users: [], usersTotal: 0 }
        const users = usersOf(found, before, first)
        return { mac, asked, at: found.at, grewSince: before?.at ?? null, totals: system && totalsAt(system), users: users.slice(0, limit), usersTotal: users.length }
    }
}

function totalsAt(row: SystemRow): ResourcesAtView['totals'] {
    return {
        at: row.at, cpuPercent: Math.round(row.cpu * 10) / 10,
        memory: { totalBytes: row.memTotal, inUseBytes: row.demand, compressedBytes: row.compressed, movedToDiskBytes: row.swap, pressure: pressureOf(row.pressure) },
        disk: { freeBytes: row.diskFree, totalBytes: row.diskTotal }
    }
}

function readSmall(path: string): string | null {
    try {
        return statSync(path).size > MEMORY_REPORT_MAX_BYTES ? null : readFileSync(path, 'utf8')
    } catch {
        return null
    }
}

function systemRow(s: SystemReading, ms: number): SystemRow {
    const cpu = s.cpuPermille / 10
    return { at: s.at, ms, cpu, cpuPeak: cpu, demand: s.demand, compressed: s.compressed, swap: s.swapUsed, swapPeak: s.swapUsed, pressure: s.pressure, diskFree: s.diskFree, memTotal: s.memTotal, diskTotal: s.diskTotal }
}

function totalsOf(s: SystemReading): ResourceTotals {
    return {
        at: s.at, cpuPercent: s.cpuPermille / 10, cores: s.cores,
        memory: { totalBytes: s.memTotal, inUseBytes: s.demand, compressedBytes: s.compressed, movedToDiskBytes: s.swapUsed, pressure: pressureOf(s.pressure) },
        disk: { freeBytes: s.diskFree, totalBytes: s.diskTotal }
    }
}

type KeptUser = Parameters<ResourceLog['addMinute']>[1][number]

const tenths = (percent: number | null): number | null => (percent === null ? null : Math.round(percent * 10))

/** What is written of a minute: every session, every program of some size, and the rest as one line. */
export function kept(rows: TallyRow[]): KeptUser[] {
    const named: KeptUser[] = []
    const rest: TallyRow[] = []
    for (const row of rows) {
        if (row.kind !== 'session' && row.memPeakKB < NAMED_MEMORY_KB && (row.cpuPeak ?? 0) < NAMED_CPU_PERCENT) rest.push(row)
        else named.push({
            kind: row.kind, key: row.kind === 'session' ? row.key.slice(SESSION_KEY.length) : row.name, name: row.name, workspace: row.workspace, words: row.programs, processes: row.processes,
            cpu: tenths(row.cpu), cpuPeak: tenths(row.cpuPeak), ...(row.cpuLater && { cpuLater: row.cpuLater }), memMB: Math.round(row.memKB / 1024), memPeakMB: Math.round(row.memPeakKB / 1024), known: row.known
        })
    }
    if (!rest.length) return named
    const sum = (of: (row: TallyRow) => number): number => rest.reduce((total, row) => total + of(row), 0)
    const cpu = rest.some((row) => row.cpu !== null) ? tenths(sum((row) => row.cpu ?? 0)) : null
    return [...named, {
        kind: 'rest', key: REST_NAME, name: REST_NAME, workspace: '', words: '', processes: sum((row) => row.processes), cpu, cpuPeak: cpu, ...(cpu === null && rest.some((row) => row.cpuLater) && { cpuLater: true as const }),
        memMB: Math.round(sum((row) => row.memKB) / 1024), memPeakMB: Math.round(sum((row) => row.memPeakKB) / 1024), known: rest.map((row) => row.known).reduce(leastKnown)
    }]
}

const MB = 1024 ** 2

/**
 * `first`: the first record after CLI Manager was started, when that was since `before`. Which session a program belongs to
 * is not kept over a start: one its session left behind has a row of its own from then on, and that is no growth. What a
 * row there from the first grew since is sure; more is not known.
 */
function usersOf(found: UsersAt, before: UsersAt | null, first: UsersAt | null): ResourceUser[] {
    const id = (user: { kind: string; key: string }): string => `${user.kind}:${user.key}`
    const byId = (users: UsersAt | null): Map<string, UsersAt['users'][number]> => new Map((users?.users ?? []).map((user) => [id(user), user]))
    const then = byId(before)
    const atStart = byId(first)
    const users = found.users.map((user): ResourceUser => {
        const earlier = then.get(id(user)) ?? atStart.get(id(user))
        const onlySinceStart = !then.has(id(user)) && earlier !== undefined && user.memMB <= earlier.memMB
        // a small program was only part of «Everything else» then: whether it grew is not known
        const folded = !earlier && user.kind !== 'session' && user.memMB * 1024 < NAMED_MEMORY_KB * 2
        const known = before !== null && !folded && !onlySinceStart && user.known !== 'at-least' && earlier?.known !== 'at-least'
        return {
            kind: user.kind as ResourceUserKind, key: user.key, name: user.name, ...(user.kind === 'session' ? { workspace: user.workspace, programs: user.words } : {}),
            processes: user.processes, cpuPercent: user.cpu === null ? null : user.cpu / 10, cpuPeakPercent: user.cpuPeak === null ? null : user.cpuPeak / 10,
            memoryBytes: user.memMB * MB, memoryPeakBytes: user.memPeakMB * MB, memoryKnown: user.known, grewBytes: known ? (user.memMB - (earlier?.memMB ?? 0)) * MB : null
        }
    })
    return users.sort((a, b) => (b.grewBytes ?? 0) - (a.grewBytes ?? 0) || (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0))
}
