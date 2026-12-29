import type { SessionScreenStatus } from './types'

/**
 * «Your turn»: a session whose turn ended while the person was not looking, kept until they answer it or press Done.
 * The green `done` mark goes away on the first look, so a question asked in plain words was lost with it.
 */
export interface YourTurnMark {
    /** when the turn ended (ms) */
    at: number
    /** pressed Done: kept so the same ended turn does not come back while its session is still green */
    checked?: true
    checkedThrough?: number
    seenFollowUp?: true
    /** a new turn is running: hidden until it is known how that one ends */
    working?: true
}

export interface EndedTurn {
    id: string
    /** the turn on screen ended then (`YourTurnMark.at`) */
    at: number
}

/** What became of a Done or a Clear. Refused: the rows it did not reach stay, and `message` says why. */
export type TurnsChecked = { status: 'done' } | { status: 'refused'; reason: 'not_saved' | 'turn_changed' | 'not_listed'; message: string }

export const TURNS_NOT_SAVED: TurnsChecked = { status: 'refused', reason: 'not_saved', message: 'Not checked off: the Mac could not save it.' }

export const turnsChanged = (changed: number, asked: number): TurnsChecked => ({
    status: 'refused', reason: 'turn_changed',
    message: asked === 1 ? 'Not checked off: the session has gone on since.' : `${changed} not checked off: ${changed === 1 ? 'that session has' : 'those sessions have'} gone on since.`
})

export function parseEndedTurns(raw: unknown): EndedTurn[] {
    if (!Array.isArray(raw)) return []
    return raw.flatMap((entry): EndedTurn[] => {
        const { id, at } = (entry ?? {}) as Partial<EndedTurn>
        return typeof id === 'string' && typeof at === 'number' && Number.isFinite(at) ? [{ id, at }] : []
    })
}

export type YourTurnMarks = Readonly<Record<string, YourTurnMark>>

/** Where a window kept the marks before main did (localStorage). */
export const YOUR_TURN_KEY = 'work-your-turn'
/** main → windows: every mark, on each change */
export const YOUR_TURN_CHANNEL = 'your-turn-changed'
export const YOUR_TURN_MAX = 200

const without = (marks: YourTurnMarks, id: string): YourTurnMarks => {
    const mark = marks[id]
    const through = mark.checked ? mark.at : mark.checkedThrough
    if (through !== undefined) return mark.checked && !mark.working ? marks : { ...marks, [id]: { at: through, checked: true } }
    const { [id]: _gone, ...rest } = marks
    return rest
}

function next(marks: YourTurnMarks, status: SessionScreenStatus): YourTurnMarks {
    const id = status.sessionId
    const mark = marks[id]
    if (status.state === 'done') {
        const at = status.unseenSince ?? 0
        if (mark && mark.at === at) return mark.working ? { ...marks, [id]: { ...mark, working: undefined } } : marks
        const through = mark?.checked ? mark.at : mark?.checkedThrough
        return { ...marks, [id]: { at, ...(through !== undefined ? { checkedThrough: through } : {}) } }
    }
    if (!mark) return marks
    if (status.state === 'working') return mark.working ? marks : { ...marks, [id]: { ...mark, working: true } }
    if (status.state !== 'idle') return without(marks, id)
    if (!mark.working) return marks
    if (!status.noReply && !mark.checked) return { ...marks, [id]: { ...mark, working: undefined, seenFollowUp: true } }
    return { ...marks, [id]: { ...mark, working: undefined } }
}

export function applyYourTurn(marks: YourTurnMarks, changes: readonly SessionScreenStatus[]): YourTurnMarks {
    const after = changes.reduce(next, marks)
    return after === marks ? marks : newestMarks(after)
}

function newestMarks(marks: YourTurnMarks): YourTurnMarks {
    const entries = Object.entries(marks)
    if (entries.length <= YOUR_TURN_MAX) return marks
    return Object.fromEntries(entries.sort(([, a], [, b]) => b.at - a.at).slice(0, YOUR_TURN_MAX))
}

const doneThrough = (mark: YourTurnMark): number => Math.max(mark.checked ? mark.at : 0, mark.checkedThrough ?? 0)

/** `saved` put under `marks`: of two marks for one session the later turn stays, and what was checked off stays checked off. */
export function mergeYourTurn(marks: YourTurnMarks, saved: YourTurnMarks): YourTurnMarks {
    const merged: Record<string, YourTurnMark> = { ...marks }
    for (const [id, old] of Object.entries(saved)) {
        const mark = marks[id]
        if (!mark) {
            merged[id] = old
            continue
        }
        const [later, earlier] = old.at > mark.at ? [old, mark] : [mark, old]
        const through = doneThrough(earlier)
        merged[id] = through === 0 || later.checked ? later
            : through >= later.at ? { at: later.at, checked: true, ...(later.working ? { working: true as const } : {}) }
            : { ...later, checkedThrough: Math.max(through, later.checkedThrough ?? 0) }
    }
    return newestMarks(merged)
}

/** Done, for the turn the person had in front of them (`at`), also while the next one runs: one that ended since stays. */
export function checkYourTurn(marks: YourTurnMarks, id: string, at: number): YourTurnMarks {
    const mark = marks[id]
    return mark?.at === at && !mark.checked ? { ...marks, [id]: { at, checked: true, ...(mark.working ? { working: true } : {}) } } : marks
}

export function yourTurnAt(marks: YourTurnMarks, id: string): number | null {
    const mark = marks[id]
    return mark && !mark.checked && !mark.working && !mark.seenFollowUp ? mark.at : null
}

export function parseYourTurn(raw: string | null): YourTurnMarks {
    try {
        return marksFrom(JSON.parse(raw ?? '{}')) ?? {}
    } catch {
        return {}
    }
}

/** The marks in what was saved; null when it is no list of marks at all. */
export function marksFrom(saved: unknown): YourTurnMarks | null {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null
    const out: Record<string, YourTurnMark> = {}
    for (const [id, value] of Object.entries(saved as Record<string, unknown>)) {
        const mark = value as Partial<YourTurnMark> | null
        if (!mark || typeof mark !== 'object' || typeof mark.at !== 'number' || !Number.isFinite(mark.at)) continue
        out[id] = {
            at: mark.at,
            ...(typeof mark.checkedThrough === 'number' ? { checkedThrough: mark.checkedThrough } : {}),
            ...(mark.checked === true ? { checked: true } : {}),
            ...(mark.working === true ? { working: true } : {}),
            ...(mark.seenFollowUp === true ? { seenFollowUp: true } : {})
        }
    }
    return out
}
