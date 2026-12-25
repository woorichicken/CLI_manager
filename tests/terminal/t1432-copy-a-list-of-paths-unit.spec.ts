import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { joinedPathForCopy, resolvePathSelection } from '../../src/renderer/src/utils/terminalPathSelection'

/**
 * T1432 (unit) — Indented rows that each hold a whole path (what `ls` prints under an agent's `⎿`) are several paths: a copy
 * over them is left to the terminal, and a word picked in one of them means that one. One path broken over two rows is still
 * joined (T64).
 */

const COLS = 110
const at = (day: number): string => `/Users/me/Downloads/project/reports/2026-12-${day}-review.html`
const link = (n: number): string => `https://github.com/example/project/pull/${n}/files#diff-0123456789abcdef`

async function draw(rows: string[]): Promise<Terminal> {
    const term = new Terminal({ cols: COLS, rows: 20, allowProposedApi: true })
    await new Promise<void>((resolve) => term.write(rows.join('\r\n'), resolve))
    return term
}

const listed = ['⏺ Bash(ls -d reports/*)', `  ⎿  ${at(24)}`, `     ${at(25)}`, `     ${at(26)}`, '', 'Done.']

test('a copy over a list of paths is not made one path', async () => {
    const term = await draw(listed)
    expect(joinedPathForCopy(term.buffer.active, COLS, { start: { x: 5, y: 1 }, end: { x: 5 + at(26).length, y: 3 } })).toBeNull()
})

test('nor over a list of addresses', async () => {
    const term = await draw([`  ${link(101)}`, `  ${link(102)}`])
    expect(joinedPathForCopy(term.buffer.active, COLS, { start: { x: 2, y: 0 }, end: { x: 2 + link(102).length, y: 1 } })).toBeNull()
})

test('a word picked in the second path means the second path', async () => {
    const term = await draw(listed)
    const from = 5 + at(25).indexOf('reports')
    const found = resolvePathSelection(term.buffer.active, COLS, { start: { x: from, y: 2 }, end: { x: from + 'reports'.length, y: 2 } })
    expect(found?.candidates).toContain(at(25))
})

test('one path broken at the edge, its rest starting with a slash, is still one', async () => {
    const whole = `/private/tmp/${'a'.repeat(COLS - 2 - 13)}/rest/of/it.html`
    const term = await draw([`  ${whole.slice(0, COLS - 2)}`, `  ${whole.slice(COLS - 2)}`])
    const rest = whole.length - (COLS - 2)
    expect(whole[COLS - 2]).toBe('/')
    expect(joinedPathForCopy(term.buffer.active, COLS, { start: { x: 2, y: 0 }, end: { x: 2 + rest, y: 1 } })).toBe(whole)
})

test('a wide letter that did not fit the last cell leaves no space in the path', async () => {
    const whole = `/tmp/${'a'.repeat(COLS - 6)}한글.md`
    const term = await draw([whole])
    expect(term.buffer.active.getLine(1)?.isWrapped).toBe(true)
    expect(joinedPathForCopy(term.buffer.active, COLS, { start: { x: 0, y: 0 }, end: { x: 7, y: 1 } })).toBe(whole)
})
