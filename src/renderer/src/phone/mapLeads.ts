import type { PhoneSession } from '../../../shared/phone'
import { FOREST_ROW_STEP, type MapLayout } from './phoneMap'

/** A lead on Map › All: a session with the lead role, or the top of a tree that has sessions under it. */
export interface LeadGroup {
    id: string
    /** leads above it that are in the outline too */
    level: number
    under: number
    /** sessions waiting for the person, itself included, that no lead further down answers for */
    waiting: number
    top: number
    bottom: number
}

type LeadFacts = Pick<PhoneSession, 'state' | 'workRole'>

export function leadGroups(
    rows: ReadonlyArray<{ id: string; depth: number }>,
    unlinked: ReadonlyArray<string>,
    layout: MapLayout,
    sessions: ReadonlyMap<string, LeadFacts>
): LeadGroup[] {
    const y = new Map(layout.nodes.map((node) => [node.id, node.y]))
    const groups: LeadGroup[] = []
    const open: Array<{ depth: number; group: LeadGroup | null }> = []
    const lines = [...rows, ...unlinked.map((id) => ({ id, depth: 0 }))]
    lines.forEach(({ id, depth }, i) => {
        while (open.length > 0 && open[open.length - 1].depth >= depth) open.pop()
        const at = y.get(id) ?? 0
        const above = open.flatMap((level) => (level.group ? [level.group] : []))
        for (const group of above) {
            group.under += 1
            group.top = Math.min(group.top, at - FOREST_ROW_STEP / 2)
            group.bottom = Math.max(group.bottom, at + FOREST_ROW_STEP / 2)
        }
        const holdsSessions = i + 1 < lines.length && lines[i + 1].depth > depth
        const isLead = sessions.get(id)?.workRole === 'lead' || (open.length === 0 && holdsSessions)
        const group: LeadGroup | null = isLead ? { id, level: above.length, under: 0, waiting: 0, top: at - FOREST_ROW_STEP / 2, bottom: at + FOREST_ROW_STEP / 2 } : null
        if (group) groups.push(group)
        const answersFor = group ?? above[above.length - 1]
        if (answersFor && sessions.get(id)?.state === 'waiting') answersFor.waiting += 1
        open.push({ depth, group })
    })
    return groups
}

/**
 * The height the person is looking at: the middle of the canvas, sliding to its edge near either end of the map —
 * a group at the very top or bottom can never be scrolled to the middle.
 */
export function viewLine(scrollTop: number, clientHeight: number, scrollHeight: number): number {
    const last = Math.max(0, scrollHeight - clientHeight)
    const half = clientHeight / 2
    if (last === 0) return half
    if (last < clientHeight) return scrollTop + (clientHeight * scrollTop) / last
    if (scrollTop < half) return scrollTop * 2
    if (last - scrollTop < half) return scrollTop + clientHeight - (last - scrollTop)
    return scrollTop + half
}

/** The innermost lead whose sessions are at `line` (unscaled map px); between two trees, the nearer one. */
export function leadAt(groups: ReadonlyArray<LeadGroup>, line: number): string | null {
    let best: { group: LeadGroup; distance: number } | null = null
    for (const group of groups) {
        const distance = line < group.top ? group.top - line : line > group.bottom ? line - group.bottom : 0
        if (distance > FOREST_ROW_STEP) continue
        if (!best || distance < best.distance || (distance === best.distance && group.level > best.group.level)) best = { group, distance }
    }
    return best?.group.id ?? null
}
