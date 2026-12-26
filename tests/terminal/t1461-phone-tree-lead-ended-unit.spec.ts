import { test, expect } from '@playwright/test'
import type { PhoneSessionsResponse } from '../../src/shared/phone'
import { foldTreeLines, treeLines, type ListLine } from '../../src/renderer/src/phone/sessionListLines'

/**
 * T1461 (unit) — A session ended from the phone leaves the list at once, before the Mac's next tree: what it had opened moves up,
 * as it will in that tree. It is not drawn under the lead before it, nor hidden in that lead's fold.
 */

type Row = { id: string; depth: number }
const data = (rows: Row[], ended: string[] = [], there: string[] = []): PhoneSessionsResponse =>
    ({
        sessions: rows.filter(({ id }) => !ended.includes(id) && !there.includes(id)).map(({ id }) => ({ id, name: id, workspaceName: 'w', state: 'idle' })),
        sessionFolders: [],
        tree: { rows, unlinked: [] },
        otherMacs: there.length ? [{ id: 'm', name: 'Mini', sessions: there.map((id) => ({ id, name: id, state: 'idle' })), list: [], tree: [] }] : undefined
    }) as unknown as PhoneSessionsResponse
const drawn = (lines: ListLine[]): string[] => lines.flatMap((line) => (line.kind === 'row' || line.kind === 'other' ? [`${line.session.id}:${line.depth}`] : []))

const TWO_LEADS: Row[] = [{ id: 'A', depth: 0 }, { id: 'A1', depth: 1 }, { id: 'B', depth: 0 }, { id: 'B1', depth: 1 }]

test('T1461 the ended lead\'s session is a root of its own', () => {
    expect(drawn(treeLines(data(TWO_LEADS, ['B']))!)).toEqual(['A:0', 'A1:1', 'B1:0'])
})

test('T1461 the folded lead before it keeps its own count and does not hide it', () => {
    const lines = foldTreeLines(treeLines(data(TWO_LEADS, ['B']))!, new Set(['A']))
    expect(drawn(lines)).toEqual(['A:0', 'B1:0'])
    expect(lines[0]).toMatchObject({ branch: { collapsed: true, count: 1 } })
})

test('T1461 ended between two: what is below moves to the one above', () => {
    const rows = [{ id: 'chief', depth: 0 }, { id: 'lead', depth: 1 }, { id: 'w', depth: 2 }, { id: 'h', depth: 3 }]
    expect(drawn(treeLines(data(rows, ['lead']))!)).toEqual(['chief:0', 'w:1', 'h:2'])
})

test('T1461 nothing ended: the depths are the Mac\'s, also under another Mac\'s session', () => {
    expect(drawn(treeLines(data(TWO_LEADS))!)).toEqual(['A:0', 'A1:1', 'B:0', 'B1:1'])
    const rows = [{ id: 'mine', depth: 0 }, { id: 'there', depth: 1 }, { id: 'under', depth: 2 }]
    expect(drawn(treeLines(data(rows, [], ['there']))!)).toEqual(['mine:0', 'there:1', 'under:2'])
})
