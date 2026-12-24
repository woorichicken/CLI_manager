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

export type Began = 'going' | StopReason
export type Next = 'started' | 'resumed after off' | 'resumed after failed' | 'stopped' | 'nothing'
const always = (why: ResourceGapWhy): Record<Next, ResourceGapWhy> => ({ started: why, 'resumed after off': why, 'resumed after failed': why, stopped: why, nothing: why })

/**
 * Why nothing was recorded between two marks: by what the first of them says (`going`: recording went on, or no mark), then
 * by what comes next. A stop explains all that follows it; with none, the next mark tells what had ended without a word.
 */
export const WHY_EMPTY: Record<Began, Record<Next, ResourceGapWhy>> = {
    off: always('recording-off'),
    failed: always('recorder-failed'),
    closed: always('app-closed'),
    going: { started: 'app-closed', 'resumed after off': 'recording-off', 'resumed after failed': 'recorder-failed', stopped: 'asleep-or-paused', nothing: 'asleep-or-paused' }
}

function whyEmpty(began: RecordingMark | undefined, next: RecordingMark | undefined): ResourceGapWhy {
    const then: Next = !next ? 'nothing' : next.kind === 'resumed' ? `resumed after ${next.after}` : next.kind
    return WHY_EMPTY[began?.kind === 'stopped' ? began.why : 'going'][then]
}

type Gap = ResourceHistoryView['gaps'][number]

/**
 * One empty stretch, cut at each mark in it; a piece too short to be a gap goes with the one before it, the first with the
 * one after. `reach`: how far past its end the mark that ended it may be.
 */
function explained(marks: RecordingMark[], from: number, to: number, reach: number, last: SystemRow | undefined): Gap[] {
    let began = marks.filter((mark) => mark.at <= from).at(-1)
    // recorded since that mark: whatever stopped it then is over
    if (began && last && began.at <= last.at - last.ms) began = undefined
    const pieces: Gap[] = []
    let start = from
    for (const mark of marks) {
        if (mark.at <= from) continue
        if (mark.at > reach) break
        const end = Math.min(mark.at, to)
        pieces.push({ from: start, to: end, why: whyEmpty(began, mark) })
        began = mark
        start = end
        if (mark.at >= to) break
    }
    if (start < to) pieces.push({ from: start, to, why: whyEmpty(began, undefined) })
    const length = (piece: Gap): number => piece.to - piece.from
    const long = pieces.filter((piece) => length(piece) > GAP_MS)
    const kept = long.length ? long : [pieces.reduce((most, piece) => (length(piece) > length(most) ? piece : most))]
    const gaps: Gap[] = []
    for (const [index, piece] of kept.entries()) {
        const whole = { from: index ? piece.from : from, to: kept[index + 1]?.from ?? to, why: piece.why }
        const before = gaps.at(-1)
        if (before?.why === whole.why) before.to = whole.to
        else gaps.push(whole)
    }
    return gaps
}

/**
 * Stretches inside [from, to] with no row; `marks` are all there are, in order: one before `from` may say why it is still
 * empty. `known` (at least `to`): up to when marks are looked at — the minute under way is no gap yet, but what began in it
 * tells what ended.
 */
export function gapsOf(rows: SystemRow[], from: number, to: number, marks: RecordingMark[], since: number | null, known = to): Gap[] {
    const gaps: Gap[] = []
    let covered = from
    let last: SystemRow | undefined
    const add = (start: number, until: number, reach: number): void => {
        const end = Math.min(until, to)
        if (end - start <= GAP_MS) return
        if (since === null || end <= since + SEAM_MS) gaps.push({ from: start, to: end, why: 'before-first-record' })
        else gaps.push(...explained(marks, start, end, reach, last))
    }
    for (const row of rows) {
        add(covered, row.at - row.ms, row.at - row.ms + SEAM_MS)
        if (row.at >= covered) last = row
        covered = Math.max(covered, row.at)
    }
    add(covered, to, known)
    return gaps
}

/** off: the person's switch · failed: the helper kept ending · closed: CLI Manager quit. */
export type StopReason = 'off' | 'failed' | 'closed'
/** When the recording began and stopped, and why: what an empty stretch is explained with. */
export type RecordingMark =
    | { at: number; kind: 'started'; afterRestart: boolean }
    /** `sinceStart`: CLI Manager was started with the recording off. */
    | { at: number; kind: 'stopped'; why: StopReason; sinceStart?: true }
    | { at: number; kind: 'resumed'; after: Exclude<StopReason, 'closed'> }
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

/** `now` tells a spell that goes on from one at the end of what was asked for, or of what was recorded. */
export function pressureSpells(rows: SystemRow[], now: number): ResourceEvent[] {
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
            detail: `${until >= newest && now - until <= GAP_MS ? `For ${minutes} min so far` : `For ${minutes} min`} · up to ${memoryWords(swap)} moved to disk`
        }
    })
}

type Told = Exclude<StopReason, 'closed'>
const STOPPED_WORDS: Record<Told, { title: string; detail: string }> = {
    off: { title: 'Recording was switched off', detail: 'Nothing is recorded while it is off' },
    failed: { title: 'Recording stopped', detail: 'The program that reads this Mac kept ending' }
}
const RESUMED_WORDS: Record<Told, { title: string; detail: string }> = {
    off: { title: 'Recording was switched on', detail: 'CLI Manager was open, the recording was off' },
    failed: { title: 'Recording went on again', detail: 'The program that reads this Mac runs again' }
}

export function eventsOf(rows: SystemRow[], stored: StoredEvent[], now: number): ResourceEvent[] {
    const events: ResourceEvent[] = [...bursts(stored, 'opened'), ...bursts(stored, 'ended'), ...diskDrops(rows), ...pressureSpells(rows, now)]
    for (const event of stored) {
        if (event.kind === 'started') events.push({ at: event.at, kind: 'app-started', title: event.afterRestart ? 'The Mac restarted' : 'CLI Manager started', detail: event.afterRestart ? 'CLI Manager started again after it' : 'Nothing is recorded while it is closed', severe: false })
        if (event.kind === 'stopped' && event.why !== 'closed' && !event.sinceStart) events.push({ at: event.at, kind: 'recording-stopped', ...STOPPED_WORDS[event.why], severe: false })
        if (event.kind === 'resumed') events.push({ at: event.at, kind: 'recording-resumed', ...RESUMED_WORDS[event.after], severe: false })
        if (event.kind === 'report') events.push({ at: event.at, kind: 'macos-memory-report', ...memoryReportWords(event), severe: event.verdict === 'mac-short' })
    }
    return events.sort((a, b) => b.at - a.at)
}
