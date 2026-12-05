import { test, expect } from '@playwright/test'
import { join } from 'path'
import { Terminal } from '@xterm/headless'
import { loadRecording, logicalText, markerVerdict, type Recording } from './marker-replay'
import { ScreenWipeGuard } from '../../src/main/screenWipeGuard'

/**
 * T368 — Claude Code's manual `/compact` erases the lines on the screen (unit, no Electron; term-loss-1205 lane 3, round 2).
 *
 * The same shape as the reports f2a636b9 · 477ecebd — a finished line cut in the middle and everything under
 * it gone — without any resize. Whether their "Compacted while idle" repaints the same way is NOT known: the
 * idle compaction did not come in a 75-minute recording, and the two automatic compactions that came inside
 * a turn (context limit) did not clear the screen at all (no `ESC[H` + `ESC[2K`). Real `claude` 2.1.337 (sonnet,
 * inline TUI `tui: "default"` as this Mac runs it, no user hooks) answered 200 marker lines `MARK-nnn … END-nnn`,
 * then `/compact` was typed (record-claude.cjs, 2026-12-05). The transcript keeps all 200.
 *
 * When the manual compaction is done Claude repaints from the top of the screen: `ESC[H`, then `ESC[2K` on every row,
 * then its banner and the "Conversation compacted" notice. Erasing row by row (EL) is not erasing the display
 * (ED2), so xterm's `scrollOnEraseInDisplay` does not move the screen into the scrollback first: whatever was
 * on the screen and not yet scrolled off is gone — here MARK-195…200 and the second half of MARK-194. Any
 * terminal does the same with these bytes (EL clears cells); the app's resize code is not involved (no resize,
 * so anchored = plain = none). The SIGWINCH repaint uses the same `ESC[H` + `ESC[2K` opening but then writes
 * the tail of the transcript back, which is why a resize loses nothing (T366).
 *
 * The app keeps them since term-loss-1205 lane 4 (rendering invariant 8): TerminalManager passes every pty chunk
 * through ScreenWipeGuard, which puts ESC[2J after the ESC[H of a whole-screen wipe — the second test replays the
 * recording through it. The first test stays on the raw bytes: it is what the program does.
 *
 * Fixture: home masked (make-fixtures.cjs), gzipped.
 */

const FIXTURE = join(__dirname, 'fixtures', 'claude-337-markers', 'compact-manual.jsonl.gz')
const MARKERS = 200
/** The `/compact` repaint: home, then erase-in-line on the first row (the resize repaint opens the same way). */
const REPAINT = '\x1b[H\x1b[2K'

function output(recording: Recording): string {
    return recording.events.map((event) => ('d' in event ? event.d : '')).join('')
}

async function replay(recording: Recording, data: string): Promise<Terminal> {
    const term = new Terminal({ cols: recording.cols, rows: recording.rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
    await new Promise<void>((resolve) => term.write(data, resolve))
    return term
}

/** Markers with any part (MARK-n or END-n) on a row of the screen, not yet in the scrollback. */
function onScreen(term: Terminal): number[] {
    const buffer = term.buffer.active
    const found = new Set<number>()
    for (let row = buffer.baseY; row < buffer.length; row++) {
        for (const match of buffer.getLine(row)!.translateToString(true).matchAll(/(?:MARK|END)-(\d{3})/g)) found.add(Number(match[1]))
    }
    return [...found].sort((a, b) => a - b)
}

test('T368 the /compact repaint erases the screen rows: the markers lost are exactly the ones on screen', async () => {
    const recording = loadRecording(FIXTURE)
    expect(recording.events.some((event) => 'event' in event)).toBe(false)
    const data = output(recording)
    const at = data.lastIndexOf(REPAINT)
    expect(at).toBeGreaterThan(0)
    expect(data.indexOf(REPAINT)).toBe(at) // one full repaint in this recording — the /compact one

    const before = await replay(recording, data.slice(0, at))
    try {
        expect(markerVerdict(logicalText(before), MARKERS)).toMatchObject({ missing: [], broken: [] })
        const screen = onScreen(before)
        expect(screen.length).toBeGreaterThan(0)

        const after = await replay(recording, data)
        try {
            const verdict = markerVerdict(logicalText(after), MARKERS)
            test.info().annotations.push({ type: 'markers', description: JSON.stringify({ onScreenBeforeRepaint: screen, after: verdict }) })
            // Every marker with a row on the screen is gone or cut; every marker wholly in the scrollback survived.
            expect([...verdict.missing, ...verdict.broken].sort((a, b) => a - b)).toEqual(screen)
            expect(verdict.missing).toEqual([195, 196, 197, 198, 199, 200])
            expect(verdict.broken).toEqual([194])
        } finally {
            after.dispose()
        }
    } finally {
        before.dispose()
    }
})

test('T368 every marker survives a /compact repaint through the screen-wipe guard', async () => {
    const recording = loadRecording(FIXTURE)
    // No resize, no key: the guard's clock is far from any window.
    const guard = new ScreenWipeGuard(recording.rows, () => 60_000)
    const guarded = recording.events.map((event) => ('d' in event ? guard.push(event.d) : '')).join('') + guard.release()
    expect(guard.decisions).toMatchObject({ saved: 1, skippedResize: 0, skippedKey: 0, skippedAltScreen: 0 })
    const term = await replay(recording, guarded)
    try {
        expect(markerVerdict(logicalText(term), MARKERS)).toMatchObject({ missing: [], broken: [] })
    } finally {
        term.dispose()
    }
})
