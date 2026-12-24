import type { HelperTick } from './helperLines'
import { programOf } from './programNames'
import type { MemoryKnown, ResourceUserKind } from '../../shared/resources'
import { leastKnown } from './condense'

export interface TallySession { id: string; name: string; workspace: string }

/** One user of the Mac over one stretch. A process counts in exactly one of these. */
export interface TallyRow {
    kind: Exclude<ResourceUserKind, 'rest'>
    key: string
    name: string
    workspace: string
    programs: string
    /** An AI agent runs in this session. */
    agent: boolean
    /** 0: it ended before the stretch did. */
    processes: number
    /** Percent of one core over the stretch, and in its busiest tick; null before there is a tick to compare with. */
    cpu: number | null
    cpuPeak: number | null
    /** `cpu` is null because the look at other users' programs failed: the next one that works brings this time too. */
    cpuLater?: true
    memKB: number
    memPeakKB: number
    /** As well as the least known of its processes is. */
    known: MemoryKnown
}

interface Seen {
    pid: number
    /** Its parent; of another user's program whose parent ended, the nearest one above that still runs. */
    ppid: number
    start: number
    own: boolean
    cpuMs: number
    /** Another user's: macOS does not tell it, so this is what was counted here of those that ended under it. */
    reapedMs: number
    memKB: number
    known: MemoryKnown
}

interface Running { ms: number; peak: number }

const ROOT_PID = 1
const AGENTS = new Set(['claude', 'codex', 'agy', 'opencode'])
/** Shells and what only holds a terminal: named only when nothing else runs in the session. */
const QUIET_PROGRAMS = new Set(['zsh', 'bash', 'sh', 'fish', 'login', 'sleep', 'tee', 'cat', 'caffeinate', 'env'])
const PROGRAMS_SHOWN = 3
/** A child that ended is added to its parent's reaped time when the parent waits for it, at most this much later. */
const REAP_WAIT_MS = 60_000

/** The same process at two looks; another user's has no start, only a time that never goes back. */
const isStill = (before: Seen, now: Seen): boolean => before.own === now.own && before.start === now.start && (now.own || now.cpuMs >= before.cpuMs)
const identity = (process: { pid: number; start: number }): string => `${process.pid}:${process.start}`

/**
 * Who uses the Mac: every process goes to the session whose terminal it descends from, else to its program. It stays
 * with that session when its parent ends (a dev server left behind) and when the session itself ends.
 */
export class ResourceTally {
    private readonly paths = new Map<string, string>()
    private processes = new Map<number, Seen>()
    private member = new Map<string, TallySession>()
    private owed = new Map<string, { ms: number; at: number }>()
    /** By process: reaped time that may be of another user's program under it, until the next look tells whether that ended. */
    private held = new Map<string, number>()
    private lastAt: number | null = null
    private othersAt: number | null = null
    private stretchFrom: number | null = null
    private use = new Map<string, Running>()
    /** Every row of the stretch under way, as last seen, with its highest memory. */
    private seen = new Map<string, TallyRow>()
    /** Who runs as of the last tick; CPU is counted by the minute and is not in it. */
    running: TallyRow[] = []

    /**
     * Takes one tick. On the one that ends a minute the finished stretch comes back, with those that ended in it; `sessions` maps each terminal's shell pid to its session.
     */
    take(tick: HelperTick, sessions: Map<number, TallySession>): { from: number | null; to: number; rows: TallyRow[] } | null {
        const at = tick.system.at
        for (const { pid, start, path } of tick.named) this.paths.set(`${pid}:${start}`, path)

        const before = this.processes
        const now = this.merge(tick, before)
        const member = this.assign(now, sessions)
        const spent = this.spent(before, now, tick.others !== null, at, Math.max(1, tick.system.cores))

        const ticked = new Map<string, Running>()
        for (const [pid, { ms, percent }] of spent) {
            const process = now.get(pid)
            if (!process) continue
            const key = this.rowKey(process, member)
            const sum = ticked.get(key) ?? { ms: 0, peak: 0 }
            ticked.set(key, { ms: sum.ms + ms, peak: sum.peak + percent })
        }
        for (const [key, { ms, peak }] of ticked) {
            const kept = this.use.get(key) ?? { ms: 0, peak: 0 }
            this.use.set(key, { ms: kept.ms + ms, peak: Math.max(kept.peak, Math.min(peak, tick.system.cores * 100)) })
        }

        this.processes = now
        this.member = member
        this.lastAt = at
        this.running = this.rows(now, member)
        for (const row of this.running) this.seen.set(row.key, { ...row, memPeakKB: Math.max(row.memKB, this.seen.get(row.key)?.memPeakKB ?? 0) })

        if (!tick.minute) return null
        const from = this.stretchFrom
        const running = new Set([...now.values()].map((process) => this.rowKey(process, member)))
        const comparable = this.othersAt !== null
        const measured = new Set([...now.values()].filter((process) => process.own || (tick.others !== null && comparable)).map((process) => this.rowKey(process, member)))
        const rows = [...this.seen.values()].map((row) => {
            const used = this.withUse(row, from, at)
            if (!running.has(row.key)) return { ...used, processes: 0, memKB: 0 }
            if (measured.has(row.key)) return used
            return { ...used, cpu: null, cpuPeak: null, ...(comparable && { cpuLater: true as const }) }
        })
        if (tick.others) this.othersAt = at
        this.stretchFrom = at
        this.use.clear()
        this.seen.clear()
        this.forgetGone(now, tick.others !== null)
        return { from, to: at, rows }
    }

    /** Whether this process ran at the last tick. */
    runs(pid: number): boolean {
        return this.processes.has(pid)
    }

    /** When this process began, null when it does not run or is another user's. */
    startOf(pid: number): number | null {
        const process = this.processes.get(pid)
        return process?.own ? process.start : null
    }

    /** After a pause (sleep, the helper restarted): nothing before it is compared with what comes. Memberships stay. */
    pause(): void {
        this.lastAt = null
        this.othersAt = null
        this.stretchFrom = null
        this.use.clear()
        this.seen.clear()
        this.owed.clear()
        this.held.clear()
        this.processes = new Map()
    }

    private merge(tick: HelperTick, before: Map<number, Seen>): Map<number, Seen> {
        const now = new Map<number, Seen>()
        for (const p of tick.own) now.set(p.pid, { ...p, own: true, known: 'exact' })
        if (!tick.others) {
            // a minute's look that failed: they may be gone, or hold more
            for (const [pid, process] of before) if (!process.own && !now.has(pid)) now.set(pid, tick.minute ? { ...process, known: 'at-least' } : process)
            return now
        }
        for (const other of tick.others) {
            if (now.has(other.pid)) continue
            const known = before.get(other.pid)
            // top's number holds until it looks again, unless more than that is in RAM by now
            const same = known && !known.own && other.cpuMs >= known.cpuMs ? known : null
            const told = same && same.known !== 'at-least' && same.memKB >= other.residentKB
            now.set(other.pid, {
                pid: other.pid, ppid: other.ppid, start: 0, own: false, cpuMs: other.cpuMs, reapedMs: same?.reapedMs ?? 0,
                ...(told ? { memKB: same.memKB, known: 'recent' as const } : { memKB: other.residentKB, known: 'at-least' as const })
            })
        }
        for (const { pid, memKB } of tick.footprints ?? []) {
            const process = now.get(pid)
            if (process && !process.own) now.set(pid, { ...process, memKB, known: 'exact' })
        }
        return now
    }

    private assign(now: Map<number, Seen>, sessions: Map<number, TallySession>): Map<string, TallySession> {
        const found = new Map<number, TallySession | null>()
        const renamed = new Map([...sessions.values()].map((session) => [session.id, session]))
        const of = (pid: number): TallySession | null => {
            const trail: number[] = []
            let session: TallySession | null = null
            let current = pid
            while (current > ROOT_PID && !trail.includes(current)) {
                const settled = found.get(current)
                if (settled !== undefined) { session = settled; break }
                const process = now.get(current)
                if (!process) break
                trail.push(current)
                const own = sessions.get(current) ?? this.member.get(identity(process))
                if (own) { session = renamed.get(own.id) ?? own; break }
                current = process.ppid
            }
            for (const step of trail) found.set(step, session)
            return session
        }
        const member = new Map<string, TallySession>()
        for (const process of now.values()) {
            const session = of(process.pid)
            if (session) member.set(identity(process), session)
        }
        return member
    }

    /**
     * CPU time spent since the last reading, by pid. Programs that began and ended in between are in their parent's
     * reaped time; what was already counted of one that ended is taken off there, so nothing counts twice.
     *
     * macOS adds a child's time to its parent whoever it ran as (measured with the setuid `top`, not with sudo itself), but
     * another user's program is looked at once a minute only: until the next look, that much of what its parent reaped is held.
     */
    private spent(before: Map<number, Seen>, now: Map<number, Seen>, withOthers: boolean, at: number, cores: number): Map<number, { ms: number; percent: number }> {
        const spent = new Map<number, { ms: number; percent: number }>()
        const { lastAt } = this
        if (lastAt === null) return spent
        this.settleGone(before, now, at)
        for (const [key, debt] of this.owed) if (at - debt.at > REAP_WAIT_MS) this.owed.delete(key)
        const underOthers = withOthers ? new Map<string, number>() : this.countedUnder(now)
        // no Mac spends more than all its cores: a child reaped long after it ended comes with its whole life at once
        const over = (ms: number, since: number | null): { ms: number; percent: number } => {
            if (since === null || at <= since) return { ms, percent: 0 }
            const most = Math.min(ms, (at - since) * cores)
            return { ms: most, percent: (most / (at - since)) * 100 }
        }
        for (const process of now.values()) {
            if (!process.own && !withOthers) continue
            const known = before.get(process.pid)
            const same = known && isStill(known, process) ? known : null
            if (!process.own) {
                // its time was last read at `othersAt`, not a tick ago; one that was not there then has spent all of it since
                if (this.othersAt !== null) spent.set(process.pid, over(process.cpuMs - (same?.cpuMs ?? 0), this.othersAt))
                continue
            }
            // a program first seen now that began before the last tick was not looked at then: its past is not this tick's
            if (!same && process.start < lastAt - 1000) continue
            const key = identity(process)
            const own = Math.max(0, process.cpuMs - (same?.cpuMs ?? 0))
            const reaped = this.afterDebt(key, Math.max(0, process.reapedMs - (same?.reapedMs ?? 0)))
            const heldBefore = this.held.get(key) ?? 0
            const hold = Math.min(reaped, Math.max(0, (underOthers.get(key) ?? 0) - heldBefore))
            const released = withOthers ? this.afterDebt(key, heldBefore) : 0
            if (withOthers) this.held.delete(key)
            else if (hold > 0) this.held.set(key, heldBefore + hold)
            const recent = over(own + reaped - hold, lastAt)
            const late = over(released, this.othersAt ?? lastAt)
            spent.set(process.pid, { ms: recent.ms + late.ms, percent: recent.percent + late.percent })
        }
        return spent
    }

    /** What was counted of each that ended is owed by the nearest one above that runs: it reaps that time, now or later. */
    private settleGone(before: Map<number, Seen>, now: Map<number, Seen>, at: number): void {
        const runs = (process: Seen): boolean => {
            const later = now.get(process.pid)
            return !!later && isStill(process, later)
        }
        for (const gone of before.values()) {
            if (runs(gone)) continue
            let parent = before.get(gone.ppid)
            for (let hops = 0; parent && !runs(parent) && hops < before.size; hops++) parent = before.get(parent.ppid)
            const key = identity(gone)
            const counted = gone.cpuMs + gone.reapedMs - (this.held.get(key) ?? 0)
            if (gone.own) this.held.delete(key)
            if (!parent) continue
            if (gone.own) for (const child of now.values()) if (!child.own && child.ppid === gone.pid) now.set(child.pid, { ...child, ppid: parent.pid })
            if (parent.own) this.owed.set(identity(parent), { ms: (this.owed.get(identity(parent))?.ms ?? 0) + counted, at })
            else {
                const above = now.get(parent.pid)!
                now.set(parent.pid, { ...above, reapedMs: above.reapedMs + counted })
            }
        }
    }

    /** By process of this user: what was counted of other users' programs under it, as of the last look at them. */
    private countedUnder(now: Map<number, Seen>): Map<string, number> {
        const under = new Map<string, number>()
        for (const other of now.values()) {
            if (other.own) continue
            let above = now.get(other.ppid)
            for (let hops = 0; above && !above.own && hops < now.size; hops++) above = now.get(above.ppid)
            if (above?.own) under.set(identity(above), (under.get(identity(above)) ?? 0) + other.cpuMs + other.reapedMs)
        }
        return under
    }

    private afterDebt(key: string, reaped: number): number {
        const debt = this.owed.get(key)
        if (!debt || reaped <= 0) return reaped
        const paid = Math.min(debt.ms, reaped)
        if (paid === debt.ms) this.owed.delete(key)
        else this.owed.set(key, { ...debt, ms: debt.ms - paid })
        return reaped - paid
    }

    private rowKey(process: Seen, member: Map<string, TallySession>): string {
        const session = member.get(identity(process))
        if (session) return `session:${session.id}`
        const program = this.program(process)
        return `${program.kind}:${program.name}`
    }

    private program(process: Seen): ReturnType<typeof programOf> {
        return programOf(this.paths.get(identity(process)) ?? 'unknown')
    }

    private rows(now: Map<number, Seen>, member: Map<string, TallySession>): TallyRow[] {
        const rows = new Map<string, TallyRow & { inside: Map<string, { count: number; memKB: number }> }>()
        for (const process of now.values()) {
            const session = member.get(identity(process))
            const program = this.program(process)
            const key = session ? `session:${session.id}` : `${program.kind}:${program.name}`
            let row = rows.get(key)
            if (!row) {
                row = {
                    kind: session ? 'session' : program.kind, key, name: session?.name ?? program.name, workspace: session?.workspace ?? '', programs: '',
                    agent: false, processes: 0, cpu: null, cpuPeak: null, memKB: 0, memPeakKB: 0, known: 'exact', inside: new Map()
                }
                rows.set(key, row)
            }
            row.processes++
            row.memKB += process.memKB
            row.memPeakKB = row.memKB
            row.known = leastKnown(row.known, process.known)
            if (!session) continue
            row.agent ||= AGENTS.has(program.name)
            const inside = row.inside.get(program.name) ?? { count: 0, memKB: 0 }
            row.inside.set(program.name, { count: inside.count + 1, memKB: inside.memKB + process.memKB })
        }
        return [...rows.values()].map(({ inside, ...row }) => ({ ...row, programs: programWords(inside) }))
    }

    private withUse(row: TallyRow, from: number | null, to: number): TallyRow {
        const use = this.use.get(row.key)
        const known = from !== null && to > from
        return {
            ...row,
            cpu: known ? ((use?.ms ?? 0) / (to - from)) * 100 : null,
            cpuPeak: known ? Math.max(use?.peak ?? 0, ((use?.ms ?? 0) / (to - from)) * 100) : null
        }
    }

    /** With no look at other users' programs their names stay: the helper tells each only once. */
    private forgetGone(now: Map<number, Seen>, withOthers: boolean): void {
        for (const key of this.paths.keys()) {
            const [pid, start] = key.split(':').map(Number)
            if (now.get(pid)?.start !== start && (start > 0 || withOthers)) this.paths.delete(key)
        }
    }
}

export function programWords(inside: Map<string, { count: number; memKB: number }>): string {
    const all = [...inside.entries()].sort((a, b) => b[1].memKB - a[1].memKB || a[0].localeCompare(b[0]))
    const loud = all.filter(([name]) => !QUIET_PROGRAMS.has(name))
    const named = loud.length ? loud : all
    const words = named.slice(0, PROGRAMS_SHOWN).map(([name, { count }]) => (count > 1 ? `${name} ×${count}` : name))
    return named.length > PROGRAMS_SHOWN ? `${words.join(', ')} +${named.length - PROGRAMS_SHOWN}` : words.join(', ')
}
