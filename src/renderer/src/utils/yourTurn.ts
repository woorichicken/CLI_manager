import type { SessionScreenStatus } from '../../../shared/types'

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

export type YourTurnMarks = Readonly<Record<string, YourTurnMark>>

export const YOUR_TURN_KEY = 'work-your-turn'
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
    if (after === marks) return marks
    const entries = Object.entries(after)
    if (entries.length <= YOUR_TURN_MAX) return after
    return Object.fromEntries(entries.sort(([, a], [, b]) => b.at - a.at).slice(0, YOUR_TURN_MAX))
}

/** Done, for the turn the person had in front of them (`at`): one that ended since stays. */
export function checkYourTurn(marks: YourTurnMarks, id: string, at: number): YourTurnMarks {
    const mark = marks[id]
    return mark?.at === at && !mark.checked && !mark.working ? { ...marks, [id]: { at, checked: true } } : marks
}

export function yourTurnAt(marks: YourTurnMarks, id: string): number | null {
    const mark = marks[id]
    return mark && !mark.checked && !mark.working && !mark.seenFollowUp ? mark.at : null
}

export function parseYourTurn(raw: string | null): YourTurnMarks {
    if (!raw) return {}
    let saved: unknown
    try {
        saved = JSON.parse(raw)
    } catch {
        return {}
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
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
