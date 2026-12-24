import { diskWords, memoryWords, type MemoryPressure, type ResourceEvent, type ResourceGapWhy, type ResourceHistoryView, type ResourcePoint } from '../../shared/resources'
import { condenseSystem, type SystemRow } from './condense'
import { memoryReportWords, type MemoryReport } from './memoryReport'

/** A record that begins this close to the first one kept is that first one. */
const SEAM_MS = 5_000
export const GAP_MS = 2 * 60_000
/** Sessions that open or end within this of each other are one line. */
const BURST_MS = 5 * 60_000
const POINTS_LIMIT = 20_000
const DISK_DROP_BYTES = 5 * 1000 ** 3
const DISK_DROP_WINDOW_MS = 60 * 60_000
/** Shorter spells of pressure one after another are one. */
const PRESSURE_CALM_MS = 5 * 60_000

export const pressureOf = (level: number): MemoryPressure => (level >= 4 ? 'critical' : level >= 2 ? 'warning' : 'normal')

function busiestMoment(rows: SystemRow[], from: number, end: number): number | null {
    if (!rows.length) return null
    const busiest = rows.reduce((most, row) => (row.cpuPeak > most.cpuPeak ? row : most))
    // `ms` here is the part of the row inside the stretch
    const start = Math.max(from, Math.min(busiest.at, end) - busiest.ms)
    return Math.round(start + busiest.ms / 2)
}

/** `rows` drawn as evenly spaced points; a stretch no row covers is a point of nulls, never a line drawn across it. */
export function pointsOf(rows: SystemRow[], from: number, to: number, stepMs: number): ResourcePoint[] {
    const points: ResourcePoint[] = []
    let first = 0
    const count = Math.min(Math.ceil((to - from) / stepMs), POINTS_LIMIT)
    for (let index = 0; index < count; index++) {
        const at = from + index * stepMs
        const end = Math.min(at + stepMs, to)
        while (first < rows.length && rows[first].at <= at) first++
        const inside: SystemRow[] = []
        for (let i = first; i < rows.length && rows[i].at - rows[i].ms < end; i++) {
            const row = rows[i]
            const overlap = Math.min(end, row.at) - Math.max(at, row.at - row.ms)
            if (overlap > 0) inside.push({ ...row, ms: overlap })
        }
        const sum = inside.length ? condenseSystem(inside) : null
        points.push({
            at, busiestAt: busiestMoment(inside, at, end),
            cpuPercent: sum && Math.round(sum.cpu * 10) / 10, cpuPeakPercent: sum && Math.round(sum.cpuPeak * 10) / 10,
            inUseBytes: sum && sum.demand, movedToDiskBytes: sum && sum.swap, movedToDiskPeakBytes: sum && sum.swapPeak,
            pressure: sum && pressureOf(sum.pressure), diskFreeBytes: sum && sum.diskFree
        })
    }
    return points
}

const WHY_STOPPED: Record<StopReason, ResourceGapWhy> = { off: 'recording-off', failed: 'recorder-failed' }

function whyEmpty(marks: RecordingMark[], start: number, end: number): ResourceGapWhy {
    const before = marks.filter((mark) => mark.at <= start).at(-1)
    if (before?.kind === 'stopped') return WHY_STOPPED[before.why]
    for (const mark of marks) {
        if (mark.kind === 'stopped' && mark.at > start && mark.at < end) return WHY_STOPPED[mark.why]
        if (mark.kind === 'resumed' && mark.at > start && mark.at <= end + SEAM_MS) return WHY_STOPPED[mark.after]
    }
    return marks.some((mark) => mark.kind === 'started' && mark.at > start && mark.at <= end + GAP_MS) ? 'app-closed' : 'asleep-or-paused'
}

/** Stretches inside [from, to] with no row; `marks` are all there are, in order: one before `from` may say why it is still empty. */
export function gapsOf(rows: SystemRow[], from: number, to: number, marks: RecordingMark[], since: number | null): ResourceHistoryView['gaps'] {
    const gaps: ResourceHistoryView['gaps'] = []
    let covered = from
    const add = (start: number, end: number): void => {
        if (end - start <= GAP_MS) return
        const before = since === null || end <= since + SEAM_MS
        gaps.push({ from: start, to: end, why: before ? 'before-first-record' : whyEmpty(marks, start, end) })
    }
    for (const row of rows) {
        add(covered, Math.min(row.at - row.ms, to))
        covered = Math.max(covered, row.at)
    }
    add(covered, to)
    return gaps
}

/** off: the person's switch · failed: the helper kept ending. */
export type StopReason = 'off' | 'failed'
/** When the recording began and stopped, and why: what an empty stretch is explained with. */
export type RecordingMark =
    | { at: number; kind: 'started'; afterRestart: boolean }
    | { at: number; kind: 'stopped'; why: StopReason }
    | { at: number; kind: 'resumed'; after: StopReason }
export type StoredEvent =
    | { at: number; kind: 'opened' | 'ended'; name: string }
    | RecordingMark
    | ({ kind: 'report' } & MemoryReport)

function bursts(events: StoredEvent[], kind: 'opened' | 'ended'): ResourceEvent[] {
    const words = kind === 'opened' ? 'opened' : 'ended'
    const groups: Array<Array<{ at: number; name: string }>> = []
    for (const event of events) {
        if (event.kind !== kind) continue
        const last = groups.at(-1)
        if (last && event.at - last[last.length - 1].at <= BURST_MS) last.push(event)
        else groups.push([event])
    }
    return groups.map((group) => {
        const [{ at, name }] = group
        const until = group[group.length - 1].at
        const minutes = Math.max(1, Math.ceil((until - at) / 60_000))
        const shared = { at, kind: kind === 'opened' ? 'sessions-opened' as const : 'sessions-ended' as const, severe: false }
        if (group.length === 1) return { ...shared, title: `${name} ${words}`, detail: 'Session' }
        const names = group.slice(0, 3).map((one) => one.name).join(', ')
        return { ...shared, until, title: `${group.length} sessions ${words} within ${minutes} min`, detail: group.length > 3 ? `${names} +${group.length - 3}` : names }
    })
}

/** Free disk that fell by 5 GB or more within an hour: one line from where it stood to where it stopped falling. */
export function diskDrops(rows: SystemRow[]): ResourceEvent[] {
    const drops: ResourceEvent[] = []
    let i = 0
    while (i < rows.length) {
        const low = rows.findIndex((row, at) => at > i && (row.at - rows[i].at > DISK_DROP_WINDOW_MS || rows[i].diskFree - row.diskFree >= DISK_DROP_BYTES))
        if (low < 0) break
        if (rows[i].diskFree - rows[low].diskFree < DISK_DROP_BYTES) { i++; continue }
        let start = i
        for (let at = i; at < low; at++) if (rows[at].diskFree >= rows[start].diskFree) start = at
        let end = low
        // it goes on while another gigabyte goes within ten minutes
        for (let at = low + 1; at < rows.length && rows[at].at - rows[end].at <= 10 * 60_000; at++) if (rows[at].diskFree < rows[end].diskFree - 1e9) end = at
        const minutes = Math.max(1, Math.round((rows[end].at - rows[start].at) / 60_000))
        drops.push({
            at: rows[start].at, until: rows[end].at, kind: 'disk-drop', severe: false,
            title: `${diskWords(rows[start].diskFree - rows[end].diskFree)} of disk filled`,
            detail: `Free disk ${diskWords(rows[start].diskFree)} → ${diskWords(rows[end].diskFree)} in ${minutes >= 90 ? `${(minutes / 60).toFixed(1)} hours` : `${minutes} min`}`
        })
        i = end + 1
    }
    return drops
}

export function pressureSpells(rows: SystemRow[]): ResourceEvent[] {
    const spells: SystemRow[][] = []
    for (const row of rows) {
        if (row.pressure < 2) continue
        const last = spells.at(-1)
        if (last && row.at - row.ms - last[last.length - 1].at <= PRESSURE_CALM_MS) last.push(row)
        else spells.push([row])
    }
    const newest = rows.at(-1)?.at ?? 0
    return spells.map((spell) => {
        const at = spell[0].at - spell[0].ms
        const until = spell[spell.length - 1].at
        const critical = spell.some((row) => row.pressure >= 4)
        const minutes = Math.max(1, Math.round((until - at) / 60_000))
        const swap = Math.max(...spell.map((row) => row.swapPeak))
        return {
            at, until, kind: 'memory-pressure' as const, severe: true, title: critical ? 'Memory ran out' : 'Memory ran short',
            detail: `${until >= newest ? `For ${minutes} min so far` : `For ${minutes} min`} · up to ${memoryWords(swap)} moved to disk`
        }
    })
}

const STOPPED_WORDS: Record<StopReason, { title: string; detail: string }> = {
    off: { title: 'Recording was switched off', detail: 'Nothing is recorded while it is off' },
    failed: { title: 'Recording stopped', detail: 'The program that reads this Mac kept ending' }
}
const RESUMED_WORDS: Record<StopReason, { title: string; detail: string }> = {
    off: { title: 'Recording was switched on', detail: 'CLI Manager was open, the recording was off' },
    failed: { title: 'Recording went on again', detail: 'The program that reads this Mac runs again' }
}

export function eventsOf(rows: SystemRow[], stored: StoredEvent[]): ResourceEvent[] {
    const events: ResourceEvent[] = [...bursts(stored, 'opened'), ...bursts(stored, 'ended'), ...diskDrops(rows), ...pressureSpells(rows)]
    for (const event of stored) {
        if (event.kind === 'started') events.push({ at: event.at, kind: 'app-started', title: event.afterRestart ? 'The Mac restarted' : 'CLI Manager started', detail: event.afterRestart ? 'CLI Manager started again after it' : 'Nothing is recorded while it is closed', severe: false })
        if (event.kind === 'stopped') events.push({ at: event.at, kind: 'recording-stopped', ...STOPPED_WORDS[event.why], severe: false })
        if (event.kind === 'resumed') events.push({ at: event.at, kind: 'recording-resumed', ...RESUMED_WORDS[event.after], severe: false })
        if (event.kind === 'report') events.push({ at: event.at, kind: 'macos-memory-report', ...memoryReportWords(event), severe: event.verdict === 'mac-short' })
    }
    return events.sort((a, b) => b.at - a.at)
}
