import { test, expect } from '@playwright/test'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { foldRows, type FoldLine } from '../../src/renderer/src/phone/terminalFold'

/**
 * T1487 — «Wrap to screen» on the phone joins the rows the Mac's terminal wrapped. Spaces that were printed where a row
 * ended are part of the line, also without a background colour: the words on both sides stay apart. What nobody printed
 * still goes: the cell a wide character left empty, the blanks a line ends with, a frame's right edge. Without Electron.
 */

const THEME = { foreground: '#e0e0e0', background: '#0f0f12', cursor: '#ffffff' }
const textOf = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

async function fold(printed: string, cols: number, showCursor = false): Promise<string[]> {
    const term = new HeadlessTerminal({ cols, rows: 10, allowProposedApi: true })
    await new Promise<void>((done) => term.write(printed, done))
    const buffer = term.buffer.active
    const cursor = showCursor ? { row: buffer.baseY + buffer.cursorY, col: buffer.cursorX } : null
    const lines = foldRows((row) => buffer.getLine(row) as FoldLine | undefined, buffer.viewportY, term.rows, term.cols, THEME, cursor)
    term.dispose()
    return lines.map((line) => textOf(line.html))
}

const COPY = 'cp notes-1.txt b.txt'
const COPY_COLS = 'cp notes-1.txt '.length

test('T1487 a space printed in the last cell of a wrapped row stays', async () => {
    expect(await fold(COPY, COPY_COLS)).toEqual([COPY])
})

test('T1487 the same line with the cursor behind it', async () => {
    expect(await fold(COPY, COPY_COLS, true)).toEqual([`${COPY} `])
})

test('T1487 several spaces across the wrap, a whole row of them included, all stay', async () => {
    const printed = `ab${' '.repeat(20)}cd`
    expect(await fold(printed, 10)).toEqual([printed])
})

test('T1487 a printed space before the cell a wide character left empty stays, once', async () => {
    const printed = `${'a'.repeat(8)} 가나다`
    expect(await fold(printed, 10)).toEqual([printed])
})

test('T1487 a frame wider than the Mac loses its right edge as a whole line', async () => {
    expect(await fold(`│ hello${' '.repeat(14)}│`, 20)).toEqual(['│ hello'])
})

test('T1487 control: the cell a wide character left empty adds no space', async () => {
    const printed = `a${'가'.repeat(12)}`
    expect(await fold(printed, 10)).toEqual([printed])
})

test('T1487 control: blanks at the end of a line go, wrapped or not, and separate lines stay separate', async () => {
    expect(await fold('one     \r\ntwo\r\n0123456789ab    \r\nend', 10)).toEqual(['one', 'two', '0123456789ab', 'end'])
})

test('T1487 control: a frame that fits loses its right edge', async () => {
    expect(await fold(`│ hello${' '.repeat(12)}│\r\n│ there${' '.repeat(12)}│`, 20)).toEqual(['│ hello', '│ there'])
})
