import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Terminal } from '@xterm/headless'
import {
    SAVE_SCREEN,
    SCREEN_WIPE_HOLD_MS,
    SCREEN_WIPE_KEY_WINDOW_MS,
    SCREEN_WIPE_RESIZE_WINDOW_MS,
    ScreenWipeGuard,
    findScreenWipes,
    readScreenWipe
} from '../../src/main/screenWipeGuard'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'
import { loadRecording, logicalText, markerVerdict, type Recording } from './marker-replay'

/**
 * T369 — the screen-wipe guard (rendering invariant 8, term-loss-1205 lane 4), unit without Electron.
 *
 * Claude Code 2.1.337 erases every row of the screen (`ESC[H`, then `ESC[2K` + `ESC[1B` per row) before it
 * repaints. After a resize, Ctrl+L or Ctrl+O it writes the conversation back; after `/compact` only its banner,
 * so the rows that were on the screen are lost (T368). The guard, in front of every reader of the pty, puts
 * `ESC[2J` after the `ESC[H` once all rows are seen to be erased — xterm (scrollOnEraseInDisplay) moves the
 * screen into the scrollback, the screen ends as it would have.
 *
 * Here: the detector, the guard's decisions (resize window, control-key window, alternate screen, partial
 * erase, chunk boundaries at every byte, hold release), "same screen, more scrollback", and every real
 * recording replayed with and without the guard — numbers to results/<METRICS_LABEL>/t369.json.
 */

const ESC = '\x1b'
const MARKERS = 200
const FIXTURES = join(__dirname, 'fixtures')
const MARKER_FIXTURES = ['width', 'height', 'burst', 'flap-height', 'flap-both', 'flap-width', 'compact-manual']
const RESIZE_FIXTURES = ['e1-idle-resize', 'e4-hidden-start', 'e6-rows']

function wipe(rows: number, separator = `${ESC}[1B`): string {
    return `${ESC}[H` + Array.from({ length: rows }, () => `${ESC}[2K`).join(separator) + separator
}

/** Pushes `chunks` one by one with a fake clock; returns everything passed on plus what was held at the end. */
function run(guard: ScreenWipeGuard, chunks: string[]): string {
    return chunks.map((chunk) => guard.push(chunk)).join('') + guard.release()
}

async function screenAndScrollback(cols: number, rows: number, data: string): Promise<{ screen: string[]; all: string[] }> {
    const term = new Terminal({ cols, rows, scrollback: 1000, scrollOnEraseInDisplay: true, allowProposedApi: true })
    try {
        await new Promise<void>((resolve) => term.write(data, resolve))
        const buffer = term.buffer.active
        const all: string[] = []
        for (let i = 0; i < buffer.length; i++) all.push(buffer.getLine(i)!.translateToString(true))
        return { screen: all.slice(buffer.baseY), all }
    } finally {
        term.dispose()
    }
}

test.describe('T369 detector', () => {
    test('reads a whole-screen wipe with ESC[1B, CRLF or LF between rows, and stops at what is not one', () => {
        expect(findScreenWipes(`a${wipe(5)}${ESC}[Hbanner`)).toEqual([{ at: 1, end: 1 + 3 + 5 * 4 + 4 * 4, rows: 5 }])
        expect(findScreenWipes(wipe(4, '\r\n')).map((w) => w.rows)).toEqual([4])
        expect(findScreenWipes(wipe(4, '\n')).map((w) => w.rows)).toEqual([4])
        // A cursor home with something else after it is no wipe; ESC[K (erase to end) is not ESC[2K.
        expect(findScreenWipes(`${ESC}[Hhello${ESC}[H${ESC}[K${ESC}[H${ESC}[2J`)).toEqual([])
        expect(readScreenWipe(`${ESC}[H${ESC}[2K${ESC}[1Bx`, 0)).toEqual({ kind: 'wipe', rows: 1, end: 7 })
        // The text runs out where more rows could follow: open, not decided.
        for (const tail of ['', ESC, `${ESC}[`, `${ESC}[1`, `${ESC}[1B`, `${ESC}[1B${ESC}[2`, '\r']) {
            expect(readScreenWipe(`${ESC}[H${ESC}[2K${tail}`, 0).kind, JSON.stringify(tail)).toBe('open')
        }
        expect(readScreenWipe(`${ESC}[H`, 0).kind).toBe('open')
        // After an erased row only a separator may follow: ESC[2 cannot become one.
        expect(readScreenWipe(`${ESC}[H${ESC}[2K${ESC}[2`, 0)).toEqual({ kind: 'wipe', rows: 1, end: 7 })
    })
})

test.describe('T369 guard', () => {
    test('saves a whole-screen wipe: ESC[2J after the ESC[H, the rest untouched', () => {
        const guard = new ScreenWipeGuard(4, () => 10_000)
        const out = run(guard, [`text${wipe(4)}${ESC}[Hbanner`])
        expect(out).toBe(`text${ESC}[H${SAVE_SCREEN}${wipe(4).slice(3)}${ESC}[Hbanner`)
        expect(guard.decisions).toEqual({ saved: 1, skippedResize: 0, skippedKey: 0, skippedAltScreen: 0, released: 0 })
    })

    test('leaves a wipe of fewer rows than the screen alone — the rows it keeps must stay', () => {
        const guard = new ScreenWipeGuard(5, () => 10_000)
        const data = `${wipe(4)}status`
        expect(run(guard, [data])).toBe(data)
        expect(guard.decisions.saved).toBe(0)
    })

    test('a wipe within the resize window, or after a lone control key, is a redraw and passes untouched', () => {
        let clock = 10_000
        const guard = new ScreenWipeGuard(4, () => clock)
        guard.resized(4)
        clock += SCREEN_WIPE_RESIZE_WINDOW_MS - 1
        expect(guard.push(wipe(4))).toBe(wipe(4))
        clock += 1
        expect(guard.push(wipe(4))).toContain(SAVE_SCREEN)

        guard.input('\x0c') // Ctrl+L
        clock += SCREEN_WIPE_KEY_WINDOW_MS - 1
        expect(guard.push(wipe(4))).toBe(wipe(4))
        clock += 1
        expect(guard.push(wipe(4))).toContain(SAVE_SCREEN)

        // Enter (alone or ending a write) opens the window too: Claude wipes 111 ms after Enter approves a plan and
        // writes the conversation back.
        guard.input('\r')
        clock += 111
        expect(guard.push(wipe(4))).toBe(wipe(4))
        guard.input('/clear\r')
        clock += 93
        expect(guard.push(wipe(4))).toBe(wipe(4))
        // `/compact` + Enter: the compaction's wipe comes 5.7 s later — that one must be saved.
        guard.input('\r')
        clock += 5_700
        expect(guard.push(wipe(4))).toContain(SAVE_SCREEN)

        // Tab, Esc, a focus report and typed text do not open the window.
        for (const input of ['\t', ESC, `${ESC}[I`, `${ESC}[Z`, '/compact', 'a']) guard.input(input)
        expect(guard.push(wipe(4))).toContain(SAVE_SCREEN)
        expect(guard.decisions).toEqual({ saved: 4, skippedResize: 1, skippedKey: 3, skippedAltScreen: 0, released: 0 })
    })

    test('the resize sets the rows a whole-screen wipe needs', () => {
        expect(new ScreenWipeGuard(4, () => 0).push(wipe(4))).toContain(SAVE_SCREEN)
        // 6 rows after the resize: 4 erased rows are a partial wipe.
        const clock = { now: 0 }
        const resized = new ScreenWipeGuard(4, () => clock.now)
        resized.resized(6)
        clock.now = 5_000
        expect(resized.push(wipe(4) + 'x')).toBe(wipe(4) + 'x')
        expect(resized.push(wipe(6))).toContain(SAVE_SCREEN)
    })

    test('the alternate screen (1049 / 1047 / 47) has no scrollback: wipes there pass untouched, also when the switch is split', () => {
        for (const mode of ['1049', '1047', '47']) {
            const guard = new ScreenWipeGuard(4, () => 10_000)
            const on = `${ESC}[?${mode}h`
            expect(run(guard, [on.slice(0, 3), on.slice(3) + wipe(4)])).toBe(on + wipe(4))
            expect(guard.push(`${ESC}[?${mode}l`)).toBe(`${ESC}[?${mode}l`)
            expect(guard.push(wipe(4))).toContain(SAVE_SCREEN)
            expect(guard.decisions).toMatchObject({ saved: 1, skippedAltScreen: 1 })
        }
    })

    test('split at every byte — in two and in three pieces — the output is the same as unsplit', () => {
        const data = `before${ESC}[?25l${wipe(6)}${ESC}[H${ESC}[1mbanner${ESC}[22m\r\nrest`
        const whole = run(new ScreenWipeGuard(6, () => 10_000), [data])
        expect(whole).toContain(SAVE_SCREEN)
        let cases = 0
        for (let i = 0; i <= data.length; i++) {
            expect(run(new ScreenWipeGuard(6, () => 10_000), [data.slice(0, i), data.slice(i)]), `cut at ${i}`).toBe(whole)
            for (let j = i; j <= data.length; j += 3) {
                expect(run(new ScreenWipeGuard(6, () => 10_000), [data.slice(0, i), data.slice(i, j), data.slice(j)]), `cut at ${i}, ${j}`).toBe(whole)
                cases++
            }
        }
        expect(cases).toBeGreaterThan(1000)
    })

    test('held bytes go out untouched when the rest does not come — and a lone ESC at a chunk end is held too', () => {
        const guard = new ScreenWipeGuard(6, () => 10_000)
        const partial = wipe(3).slice(0, -2)
        expect(guard.push(`x${partial}`)).toBe('x')
        expect(guard.holding).toBe(true)
        expect(guard.release()).toBe(partial)
        expect(guard.decisions.released).toBe(1)
        // What follows the timed-out piece is not a wipe any more (no ESC[H in front of it).
        expect(guard.push(`${ESC}[1B${ESC}[2K`)).toBe(`${ESC}[1B${ESC}[2K`)
        expect(guard.push(`abc${ESC}`)).toBe('abc')
        expect(guard.push('[1m')).toBe(`${ESC}[1m`)
        expect(SCREEN_WIPE_HOLD_MS).toBeLessThanOrEqual(50)
    })

    test('same screen, more scrollback: the guarded bytes end on the screen the program drew, the old rows kept above', async () => {
        const before = Array.from({ length: 12 }, (_, n) => `line ${n + 1}`).join('\r\n')
        const data = `${before}${wipe(6)}${ESC}[Hbanner\r\nnotice`
        const plain = await screenAndScrollback(20, 6, data)
        const guarded = await screenAndScrollback(20, 6, run(new ScreenWipeGuard(6, () => 10_000), [data]))
        expect(guarded.screen).toEqual(plain.screen)
        expect(plain.all.filter((row) => row.startsWith('line'))).toHaveLength(6) // lines 7–12 were on the screen: gone
        expect(guarded.all.filter((row) => row.startsWith('line'))).toHaveLength(12)
    })
})

interface Row {
    recording: string
    resizes: number
    wipes: number
    decisions: ScreenWipeGuard['decisions']
    sameScreen: boolean
    logicalLines: [number, number]
    duplicateLines: [number, number]
    markersLost?: [number, number]
}
const rows: Row[] = []

test.afterAll(() => {
    const directory = join(__dirname, 'results', process.env.METRICS_LABEL ?? 'current')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 't369.json'), JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(), rows }, null, 2) + '\n')
})

/** Non-blank logical lines (4+ characters) that occur more than once, counted per extra copy. */
function duplicateLines(text: string): number {
    const counts = new Map<string, number>()
    for (const line of text.split('\n')) {
        const key = line.trim()
        if (key.length >= 4) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    let extra = 0
    for (const count of counts.values()) extra += Math.max(0, count - 1)
    return extra
}

/** The recording into a headless xterm (resizes by resizeKeepingBottom), with or without the guard on a clock of the recording's times. */
async function replay(recording: Recording, guarded: boolean): Promise<{ text: string; screen: string; decisions: ScreenWipeGuard['decisions'] }> {
    const term = new Terminal({ cols: recording.cols, rows: recording.rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
    let clock = 0
    const guard = new ScreenWipeGuard(recording.rows, () => clock)
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve))
    try {
        for (const event of recording.events) {
            clock = event.t
            if ('d' in event) await write(guarded ? guard.push(event.d) : event.d)
            else {
                if (guarded) guard.resized(event.rows)
                resizeKeepingBottom(term, event.cols, event.rows)
            }
        }
        if (guarded) await write(guard.release())
        const buffer = term.buffer.active
        const screen: string[] = []
        for (let y = 0; y < term.rows; y++) screen.push(buffer.getLine(buffer.baseY + y)!.translateToString(true))
        return { text: logicalText(term), screen: screen.join('\n'), decisions: guard.decisions }
    } finally {
        term.dispose()
    }
}

const RECORDINGS = [
    ...MARKER_FIXTURES.map((name) => ({ name, file: join(FIXTURES, 'claude-337-markers', `${name}.jsonl.gz`), markers: true })),
    ...RESIZE_FIXTURES.map((name) => ({ name, file: join(FIXTURES, 'resize-recordings', `${name}.jsonl`), markers: false }))
]

for (const { name, file, markers } of RECORDINGS) {
    test(`T369 ${name}: with the guard the screen is the same and no resize repaint is saved`, async () => {
        const recording = loadRecording(file)
        const resizes = recording.events.filter((event) => 'event' in event).length
        const wipes = findScreenWipes(recording.events.map((event) => ('d' in event ? event.d : '')).join('')).length
        const plain = await replay(recording, false)
        const guarded = await replay(recording, true)
        const row: Row = {
            recording: name,
            resizes,
            wipes,
            decisions: guarded.decisions,
            sameScreen: plain.screen === guarded.screen,
            logicalLines: [plain.text.split('\n').length, guarded.text.split('\n').length],
            duplicateLines: [duplicateLines(plain.text), duplicateLines(guarded.text)]
        }
        if (markers) {
            const lost = (text: string) => { const verdict = markerVerdict(text, MARKERS); return verdict.missing.length + verdict.broken.length }
            row.markersLost = [lost(plain.text), lost(guarded.text)]
        }
        rows.push(row)
        test.info().annotations.push({ type: 'guard', description: JSON.stringify(row) })
        expect(row.sameScreen).toBe(true)
        if (resizes > 0) {
            // Every wipe in these recordings is a resize repaint (2–57 ms after the resize): none saved, no copy added.
            expect(guarded.decisions).toMatchObject({ saved: 0, skippedResize: wipes })
            expect(row.duplicateLines[1]).toBe(row.duplicateLines[0])
            expect(guarded.text).toBe(plain.text)
        } else {
            // compact-manual: the one wipe is the compaction's — saved, and every marker is back.
            expect(guarded.decisions).toMatchObject({ saved: 1 })
            expect(row.markersLost).toEqual([7, 0])
        }
    })
}
