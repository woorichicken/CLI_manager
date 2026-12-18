import { test, expect } from '@playwright/test'
import type { PhoneSession, PhoneSessionsResponse } from '../../src/shared/phone'
import { foldTreeLines, treeLines, type ListLine } from '../../src/renderer/src/phone/sessionListLines'

/**
 * T640 — bbc5ac84, no Electron: the phone's Tree folds a branch as the Mac sidebar does (dca55fd6 · T251).
 *  A row with deeper rows after it has a branch; folding hides that run and counts it, with the waiting · error · done
 *  inside. «Not in a tree» rows never fold (they get the same empty fold slot as leaves). A folded row whose run holds the
 *  open session says so (the Mac's holdsActive). Under a status filter the fold is over the rows the filter left, and a fold
 *  saved for a row the filter hides waits for it. Fails before: no `foldTreeLines`.
 */

const session = (id: string, state: PhoneSession['state'] = 'idle'): PhoneSession =>
    ({ id, name: id, workspaceName: 'w', state, pinned: false }) as PhoneSession

function data(states: Record<string, PhoneSession['state']> = {}): PhoneSessionsResponse {
    const ids = ['chief', 'leadA', 'w1', 'w2', 'leadB', 'w3', 'solo']
    return {
        sessions: ids.map((id) => session(id, states[id])),
        sessionFolders: [],
        tree: {
            rows: [
                { id: 'chief', depth: 0 },
                { id: 'leadA', depth: 1 },
                { id: 'w1', depth: 2 },
                { id: 'w2', depth: 2 },
                { id: 'leadB', depth: 1 },
                { id: 'w3', depth: 2 }
            ],
            unlinked: ['solo']
        }
    } as unknown as PhoneSessionsResponse
}

const rows = (lines: ListLine[]) => lines.flatMap((line) => (line.kind === 'row' ? [line.session.id] : []))
const branchOf = (lines: ListLine[], id: string) => {
    const line = lines.find((l) => l.kind === 'row' && l.session.id === id)
    return line?.kind === 'row' ? line.branch : undefined
}

test('T640 nothing folded: every row shown, a branch on each row with rows under it, none on leaves or «Not in a tree»', () => {
    const lines = foldTreeLines(treeLines(data())!, new Set())
    expect(rows(lines)).toEqual(['chief', 'leadA', 'w1', 'w2', 'leadB', 'w3', 'solo'])
    expect(branchOf(lines, 'chief')).toEqual({ collapsed: false, holdsActive: false, count: 5, waiting: 0, error: 0, done: 0 })
    expect(branchOf(lines, 'leadA')).toEqual({ collapsed: false, holdsActive: false, count: 2, waiting: 0, error: 0, done: 0 })
    expect(branchOf(lines, 'w1')).toBeNull()
    expect(branchOf(lines, 'solo')).toBeNull()
    expect(lines.some((line) => line.kind === 'folder' && line.title === 'Not in a tree')).toBe(true)
})

test('T640 a folded row hides its run and counts what waits, failed or finished inside', () => {
    const lines = foldTreeLines(treeLines(data({ w1: 'waiting', w2: 'error' }))!, new Set(['leadA']))
    expect(rows(lines)).toEqual(['chief', 'leadA', 'leadB', 'w3', 'solo'])
    expect(branchOf(lines, 'leadA')).toEqual({ collapsed: true, holdsActive: false, count: 2, waiting: 1, error: 1, done: 0 })
    const chief = foldTreeLines(treeLines(data({ w1: 'waiting', w3: 'done' }))!, new Set(['chief', 'leadA']))
    expect(rows(chief)).toEqual(['chief', 'solo'])
    expect(branchOf(chief, 'chief')).toEqual({ collapsed: true, holdsActive: false, count: 5, waiting: 1, error: 0, done: 1 })
})

test('T640 a saved fold of a leaf or an unknown id does nothing', () => {
    const lines = foldTreeLines(treeLines(data())!, new Set(['w1', 'solo', 'gone']))
    expect(rows(lines)).toEqual(['chief', 'leadA', 'w1', 'w2', 'leadB', 'w3', 'solo'])
})

test('T640 under a status filter the fold is over the rows left; a fold hidden by the filter waits for it', () => {
    const d = data({ leadA: 'waiting', w1: 'waiting', w2: 'waiting', w3: 'waiting' })
    const filtered = foldTreeLines(treeLines(d, 'waiting')!, new Set(['leadA', 'chief']))
    expect(rows(filtered)).toEqual(['leadA', 'w3'])
    expect(branchOf(filtered, 'leadA')).toEqual({ collapsed: true, holdsActive: false, count: 2, waiting: 2, error: 0, done: 0 })
    const unfiltered = foldTreeLines(treeLines(d)!, new Set(['leadA', 'chief']))
    expect(rows(unfiltered)).toEqual(['chief', 'solo'])
})

test('T640 a folded row over the open session holds it; an open one, or one without it, does not', () => {
    const lines = treeLines(data())!
    const folded = foldTreeLines(lines, new Set(['leadA', 'leadB']), 'w2')
    expect(branchOf(folded, 'leadA')).toMatchObject({ collapsed: true, holdsActive: true })
    expect(branchOf(folded, 'leadB')).toMatchObject({ collapsed: true, holdsActive: false })
    expect(branchOf(folded, 'chief')).toMatchObject({ collapsed: false, holdsActive: false })
    const chief = foldTreeLines(lines, new Set(['chief']), 'w3')
    expect(branchOf(chief, 'chief')).toMatchObject({ collapsed: true, holdsActive: true })
    expect(branchOf(foldTreeLines(lines, new Set(['leadA']), 'leadA'), 'leadA')).toMatchObject({ holdsActive: false })
})

test('T640 only loose sessions: every row has the empty slot', () => {
    const d = data()
    d.tree = { rows: [], unlinked: ['solo', 'w1'] }
    const lines = foldTreeLines(treeLines(d)!, new Set())
    expect(rows(lines)).toEqual(['solo', 'w1'])
    expect(branchOf(lines, 'solo')).toBeNull()
})
