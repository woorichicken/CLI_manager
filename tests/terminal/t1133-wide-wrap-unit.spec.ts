import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { buildShellPeek } from '../../src/main/shellPeek'
import { registerFilePathLinks } from '../../src/renderer/src/utils/filePathLinkProvider'
import { foldRows, FOLD_CURSOR_CLASS, type FoldLine } from '../../src/renderer/src/phone/terminalFold'
import { Terminal as HeadlessTerminal } from '@xterm/headless'

/**
 * T1133 — a wide character (한글) that does not fit the last cell goes to the next row and xterm
 * leaves that cell empty (no character, width 1, not a space). Every reader that joins rows the
 * terminal wrapped — the mirror's lineToCursor / summary / logicalTail / styledLogicalTail behind
 * the shell peek, the file path link provider's cell mapping, the phone's «Wrap to screen» fold —
 * must join them back to the line the program printed, without inventing a space at the seam.
 * A space that was printed (a full row) stays, and so does a cell erased after the fact when the
 * next row starts narrow. Without Electron.
 * Fails on the code before this change: the rows are joined through `translateToString(false)` and
 * `getChars() || ' '`, which read the empty cell as a space.
 */

const ID = 's1'

// one Latin letter, then wide ones: an even width leaves one empty cell at the right edge
const LINE = 'a' + '가나다라마바사아자차카타파하'.repeat(4)

function mirrorOf(cols: number): { mirror: TerminalMirror; events: EventEmitter; print: (data: string) => Promise<void> } {
    const events = new EventEmitter()
    const terminals = { events, getSize: () => ({ cols, rows: 24 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', ID, cols, 24)
    return {
        mirror,
        events,
        print: async (data) => {
            events.emit('output', ID, data)
            await mirror.flush(ID)
        }
    }
}

test('T1133 control: an all-wide line with no empty cell comes back whole', async () => {
    const { mirror, print } = mirrorOf(80)
    await print(LINE.slice(1) + '\r\n')
    expect(mirror.logicalTail(ID, 10)).toEqual([LINE.slice(1)])
})

test('T1133 mirror readers join a wrapped Korean line without a space', async () => {
    const { mirror, print } = mirrorOf(80)
    await print(LINE)
    expect(mirror.lineToCursor(ID)).toBe(LINE)
    expect(mirror.logicalTail(ID, 10)).toEqual([LINE])
    expect(mirror.summary(ID).text).toBe(LINE)
    const styled = mirror.styledLogicalTail(ID, 5)
    expect(styled[0].text).toBe(LINE)
    expect(styled[0].runs.map((run) => run.text).join('')).toBe(LINE)
    const peek = await buildShellPeek(ID, { mirror, mask: {} } as never)
    expect(peek.lines.map((line) => line.map((run) => run.text).join(''))).toEqual([LINE])
})

test('T1133 a long all-wide line at 81 columns joins whole, plain head and styled part alike', async () => {
    const { mirror, print } = mirrorOf(81)
    const long = '가'.repeat(3000)
    await print(long)
    expect(mirror.logicalTail(ID, 5)).toEqual([long])
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(long)
})

test('T1133 the peek of a background-coloured wrapped Korean line is the line', async () => {
    const { mirror, print } = mirrorOf(80)
    await print(`\x1b[44m${LINE}\x1b[0m\r\n`)
    const peek = await buildShellPeek(ID, { mirror, mask: {} } as never)
    expect(peek.lines.map((line) => line.map((run) => run.text).join(''))).toEqual([LINE])
})

test('T1133 a Korean line wrapped again by a resize joins without a space', async () => {
    const { mirror, events, print } = mirrorOf(80)
    // a finished line: xterm's own reflow drops cells of a line the cursor is still on
    await print(LINE + '\r\n')
    events.emit('resized', ID, 60, 24)
    await mirror.flush(ID)
    expect(mirror.logicalTail(ID, 10)).toEqual([LINE])
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(LINE)
})

test('T1133 opposite: a space printed in the last cell stays (full row, wide next)', async () => {
    const { mirror, print } = mirrorOf(80)
    const printed = 'a'.repeat(79) + ' ' + '가나다'
    await print(printed)
    expect(mirror.lineToCursor(ID)).toBe(printed)
    expect(mirror.logicalTail(ID, 10)).toEqual([printed])
    expect(mirror.summary(ID).text).toBe(printed)
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(printed)
})

test('T1133 a printed space before the empty cell stays exactly one space', async () => {
    const { mirror, print } = mirrorOf(80)
    const printed = 'a'.repeat(78) + ' ' + '가나다'
    await print(printed)
    expect(mirror.lineToCursor(ID)).toBe(printed)
    expect(mirror.logicalTail(ID, 10)).toEqual([printed])
    expect(mirror.summary(ID).text).toBe(printed)
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(printed)
})

test('T1133 opposite: a space printed in the last cell stays when the next row is narrow', async () => {
    const { mirror, print } = mirrorOf(80)
    const printed = 'a'.repeat(79) + ' ' + 'bcd'
    await print(printed)
    expect(mirror.lineToCursor(ID)).toBe(printed)
    expect(mirror.logicalTail(ID, 10)).toEqual([printed])
    expect(mirror.summary(ID).text).toBe(printed)
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(printed)
})

test('T1133 opposite: a cell erased after the wrap stays a space when the next row starts narrow', async () => {
    const { mirror, print } = mirrorOf(80)
    const expected = 'x'.repeat(79) + ' ' + 'y'
    await print('x'.repeat(80) + 'y' + '\x1b[1;80H\x1b[K')
    expect(mirror.logicalTail(ID, 10)).toEqual([expected])
    expect(mirror.styledLogicalTail(ID, 5)[0].text).toBe(expected)
})

test.describe('T1133 file path links across a wrap', () => {
    interface LinkRange { range: { start: { x: number; y: number }; end: { x: number; y: number } }; text: string }

    async function linksOnRowTwo(data: string): Promise<LinkRange[]> {
        const term = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true })
        await new Promise<void>((resolve) => term.write(data, resolve))
        let provider: { provideLinks(lineNumber: number, callback: (links: LinkRange[] | undefined) => void): void } | undefined
        const fake = {
            buffer: term.buffer,
            registerLinkProvider: (p: never) => {
                provider = p
                return { dispose: () => {} }
            }
        }
        registerFilePathLinks(fake as never, '/tmp')
        let links: LinkRange[] | undefined
        provider!.provideLinks(2, (found) => { links = found ?? [] })
        term.dispose()
        return links ?? []
    }

    test('T1133 a path after a wide character that left an empty cell links at its cells', async () => {
        const links = await linksOnRowTwo('a' + '가'.repeat(39) + '나 src/app.ts')
        expect(links.length).toBe(1)
        expect(links[0].text).toBe('src/app.ts')
        expect(links[0].range.start).toEqual({ x: 4, y: 2 })
        expect(links[0].range.end).toEqual({ x: 13, y: 2 })
    })

    test('T1133 opposite: the same path behind a printed space links at the same cells', async () => {
        const links = await linksOnRowTwo('a'.repeat(79) + ' ' + '나 src/app.ts')
        expect(links.length).toBe(1)
        expect(links[0].text).toBe('src/app.ts')
        expect(links[0].range.start).toEqual({ x: 4, y: 2 })
        expect(links[0].range.end).toEqual({ x: 13, y: 2 })
    })
})

test.describe('T1133 the phone fold across a wrap', () => {
    const THEME = { foreground: '#e0e0e0', background: '#0f0f12', cursor: '#ffffff' }
    const write = (term: InstanceType<typeof HeadlessTerminal>, data: string): Promise<void> => new Promise((resolve) => term.write(data, resolve))
    const textOf = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

    function fold(data: string, cursor: { row: number; col: number } | null): Promise<Array<{ html: string }>> {
        const term = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true })
        return write(term, data).then(() => {
            const buffer = term.buffer.active
            const lines = foldRows((row) => buffer.getLine(row) as FoldLine | undefined, buffer.viewportY, term.rows, term.cols, THEME, cursor)
            term.dispose()
            return lines
        })
    }

    test('T1133 a background-coloured wrapped Korean line folds into the line', async () => {
        const lines = await fold(`\x1b[44m${LINE}\x1b[0m`, null)
        expect(textOf(lines[0].html)).toBe(LINE)
    })

    test('T1133 opposite: a printed space in the last cell survives the fold', async () => {
        const printed = 'a'.repeat(79) + ' ' + '가나'
        const lines = await fold(`\x1b[44m${printed}\x1b[0m`, null)
        expect(textOf(lines[0].html)).toBe(printed)
    })

    test('T1133 the cursor on the empty cell still draws its block over a blank', async () => {
        const lines = await fold(`\x1b[44m${LINE}\x1b[0m`, { row: 0, col: 79 })
        expect(lines[0].html).toContain(FOLD_CURSOR_CLASS)
        expect(lines[0].html).toMatch(new RegExp(`<span class="${FOLD_CURSOR_CLASS}"[^>]*> </span>`))
        const before = lines[0].html.slice(0, lines[0].html.indexOf(`<span class="${FOLD_CURSOR_CLASS}"`))
        expect(textOf(before)).toBe(LINE.slice(0, 40))
    })
})
