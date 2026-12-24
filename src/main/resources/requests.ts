import { RESOURCE_RANGES, type ResourceRange } from '../../shared/resources'
import { POINTS_DEFAULT, POINTS_MAX } from './ResourceHistory'
import { KEEP_DAYS } from './ResourceLog'

export type Asked<T> = { ok: true; value: T } | { ok: false; message: string }

const LONGEST_MS = (KEEP_DAYS + 1) * 24 * 60 * 60_000
const USERS_DEFAULT = 30
const USERS_MAX = 500
const isRange = (value: string): value is ResourceRange => Object.hasOwn(RESOURCE_RANGES, value)

/** Past this a number is no moment (year 2100); far past it, adding a step no longer changes it. */
const LAST_MOMENT = 4_102_444_800_000
const inRange = (at: number): number | null => (Number.isFinite(at) && at > 0 && at < LAST_MOMENT ? at : null)

/** Milliseconds since 1970, or an ISO time with its zone — a time without one would mean another moment on another Mac. */
export function readMoment(value: unknown): number | null {
    if (typeof value === 'number') return inRange(value)
    if (typeof value !== 'string') return null
    if (/^\d{12,14}$/.test(value)) return inRange(Number(value))
    // a «+» sent as it is in an address arrives as a space
    const iso = value.replace(/ (?=\d{2}:?\d{2}$)/, '+')
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return null
    return inRange(Date.parse(iso))
}

const MOMENT_HELP = 'milliseconds since 1970 or an ISO time with its zone, e.g. 2026-12-24T06:18:00+09:00'

function whole(value: unknown, name: string, fallback: number, max: number): Asked<number> {
    if (value === undefined || value === null || value === '') return { ok: true, value: fallback }
    const number = Number(value)
    return Number.isInteger(number) && number >= 1 && number <= max ? { ok: true, value: number } : { ok: false, message: `${name} must be a whole number from 1 to ${max}` }
}

export function readHistoryRequest(raw: Record<string, unknown>, now: number): Asked<{ from: number; to: number; points: number }> {
    const points = whole(raw.points, 'points', POINTS_DEFAULT, POINTS_MAX)
    if (!points.ok) return points
    if (raw.range !== undefined && raw.from !== undefined) return { ok: false, message: 'Send range, or from and to — not both' }
    const to = raw.to === undefined ? now : readMoment(raw.to)
    if (to === null) return { ok: false, message: `to must be ${MOMENT_HELP}` }
    if (raw.from === undefined) {
        const range = raw.range ?? '24h'
        if (typeof range !== 'string' || !isRange(range)) return { ok: false, message: `range must be one of ${Object.keys(RESOURCE_RANGES).join(', ')}` }
        return { ok: true, value: { from: to - RESOURCE_RANGES[range], to, points: points.value } }
    }
    const from = readMoment(raw.from)
    if (from === null) return { ok: false, message: `from must be ${MOMENT_HELP}` }
    if (from >= to) return { ok: false, message: 'from must be before to' }
    if (to - from > LONGEST_MS) return { ok: false, message: `At most ${KEEP_DAYS + 1} days at once; ${KEEP_DAYS} days are kept` }
    return { ok: true, value: { from, to, points: points.value } }
}

export function readAtRequest(raw: Record<string, unknown>, now: number): Asked<{ time: number; limit: number }> {
    const limit = whole(raw.limit, 'limit', USERS_DEFAULT, USERS_MAX)
    if (!limit.ok) return limit
    const time = raw.time === undefined ? now : readMoment(raw.time)
    return time === null ? { ok: false, message: `time must be ${MOMENT_HELP}` } : { ok: true, value: { time, limit: limit.value } }
}
