import type { ResourceEvent, ResourceHistoryView, ResourcePoint } from '../../../../shared/resources'

const DAY_MS = 86_400_000
const pad = (value: number): string => String(value).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** «06:18» today, «Dec 23, 06:18» on another day. */
export function momentWords(at: number, now: number = Date.now()): string {
    const date = new Date(at)
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
    return date.toDateString() === new Date(now).toDateString() ? time : `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`
}

/** The smallest of 1, 2, 2.5, 5 × 10ⁿ that holds `value`. */
export function niceMax(value: number): number {
    if (value <= 0) return 1
    const power = 10 ** Math.floor(Math.log10(value))
    return [1, 2, 2.5, 5, 10].map((step) => step * power).find((step) => step >= value)!
}

const TICK_STEPS_MIN = [10, 15, 30, 60, 120, 180, 360, 720, 1440]
/** Longer than this the words are dates. */
const DATES_FROM_MS = 1.5 * DAY_MS

/** Round moments of this Mac's clock, few enough to leave `minGapPx` between them; under dates, each midnight. */
export function timeTicks(from: number, to: number, width: number, minGapPx = 90): number[] {
    const most = Math.max(2, Math.floor(width / minGapPx))
    const minutes = TICK_STEPS_MIN.find((step) => (to - from) / (step * 60_000) <= most) ?? TICK_STEPS_MIN[TICK_STEPS_MIN.length - 1]
    const midnight = new Date(from)
    midnight.setHours(0, 0, 0, 0)
    const ticks: number[] = []
    if (to - from > DATES_FROM_MS) {
        // by the calendar: a day is not always 24 hours
        for (; midnight.getTime() <= to; midnight.setDate(midnight.getDate() + 1)) if (midnight.getTime() >= from) ticks.push(midnight.getTime())
        return ticks
    }
    for (let at = midnight.getTime(); at <= to; at += minutes * 60_000) if (at >= from) ticks.push(at)
    return ticks
}

export const tickWords = (at: number, from: number, to: number): string => {
    const date = new Date(at)
    return to - from > DATES_FROM_MS ? `${MONTHS[date.getMonth()]} ${date.getDate()}` : `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Runs of points that have a value: a line is drawn along each, never from one to the next, nor over a gap shorter than a point. */
export function runsOf({ points, gaps, stepMs }: Pick<ResourceHistoryView, 'points' | 'gaps' | 'stepMs'>, value: (point: ResourcePoint) => number | null): Array<Array<{ at: number; value: number }>> {
    const runs: Array<Array<{ at: number; value: number }>> = []
    const broken = (from: number, to: number): boolean => gaps.some((gap) => gap.from < to + stepMs / 2 && gap.to > from + stepMs / 2)
    let open = false
    let before = 0
    for (const point of points) {
        const read = value(point)
        if (read === null) { open = false; continue }
        if (!open || broken(before, point.at)) runs.push([])
        before = point.at
        runs[runs.length - 1].push({ at: point.at, value: read })
        open = true
    }
    return runs
}

/** The moment a point is looked at: its busiest, or its middle when nothing was recorded. */
export const pointMoment = (history: ResourceHistoryView, index: number): number => history.points[index].busiestAt ?? Math.min(history.points[index].at + history.stepMs / 2, history.to)

export function pointIndexAt(history: ResourceHistoryView, at: number): number {
    return Math.max(0, Math.min(history.points.length - 1, Math.floor((at - history.from) / history.stepMs)))
}

/** The moment to look at for an event: once it had happened. */
export function eventMoment(event: ResourceEvent): number {
    return event.kind === 'memory-pressure' ? Math.min(event.at + 60_000, event.until ?? Infinity) : event.until ?? event.at
}

/** A session coming or going alone is in the list; on the chart it would hide the marks that matter. */
export const markedOnChart = (event: ResourceEvent): boolean => event.severe || (event.kind !== 'sessions-opened' && event.kind !== 'sessions-ended') || event.until !== undefined
