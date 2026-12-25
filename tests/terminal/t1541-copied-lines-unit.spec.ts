import { test, expect } from '@playwright/test'
import { joinedPathForCopy, resolvePathSelection, type PathBuffer } from '../../src/renderer/src/utils/terminalPathSelection'

/** T1541 — what is copied from, or opened off, the terminal is what was on its lines: two words and two paths stay two. */

function screen(rows: Array<{ text: string; wrapped?: boolean }>, columns: number): PathBuffer {
    return {
        getLine: (y) => {
            const row = rows[y]
            if (!row) return undefined
            return { length: columns, isWrapped: row.wrapped === true, getCell: (x) => ({ getWidth: () => 1, getChars: () => row.text[x] ?? '' }) }
        }
    }
}

const wrapped = (text: string, columns: number): PathBuffer => {
    const rows: Array<{ text: string; wrapped?: boolean }> = []
    for (let at = 0; at < text.length; at += columns) rows.push({ text: text.slice(at, at + columns), wrapped: at > 0 })
    return screen(rows, columns)
}

test('T1541 a line that wraps right after a space keeps the space in the copy', () => {
    // «rm -rf build » fills 13 columns, «cache» goes on below; the copy is the terminal's own (null) or holds the space
    const copied = joinedPathForCopy(wrapped('rm -rf build cache', 13), 13, { start: { x: 7, y: 0 }, end: { x: 5, y: 1 } })
    expect(copied === null || copied === 'build cache', `copied «${copied}»`).toBe(true)
})

test('T1541 a file name at the end of such a line is opened by its own name', () => {
    const found = resolvePathSelection(wrapped('cat notes.txt more.txt', 14), 14, { start: { x: 4, y: 0 }, end: { x: 13, y: 0 } })
    expect(found!.candidates[0]).toBe('notes.txt')
})

test('T1541 two indented paths, one a line, are not copied as one', () => {
    const first = '  /Users/me/work/project/docs/first-report.md'
    const second = '  /Users/me/work/project/docs/second-report.md'
    const copied = joinedPathForCopy(screen([{ text: first }, { text: second }], 80), 80, { start: { x: 2, y: 0 }, end: { x: second.length, y: 1 } })
    expect(copied).toBeNull()
})

test('T1541 one path broken over two rows still copies as one', () => {
    const upper = `  /Users/me/work/${'deep/'.repeat(12)}fold`
    const lower = '  er/report.md'
    const columns = upper.length + 2
    const copied = joinedPathForCopy(screen([{ text: upper }, { text: lower }], columns), columns, { start: { x: 2, y: 0 }, end: { x: lower.length, y: 1 } })
    expect(copied).toBe(`${upper.trim()}er/report.md`)
})
