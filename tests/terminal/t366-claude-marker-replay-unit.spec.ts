import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Terminal } from '@xterm/headless'
import { loadRecording, logicalText, markerVerdict, replayRecording, resizesWhileStreaming, type MarkerVerdict, type ReplayMode } from './marker-replay'

/**
 * T366 — a real Claude Code 2.1.337 answer streamed through window resizes loses no line (unit, no Electron).
 *
 * term-loss-1205 lane 3. Claude (sonnet, no tools) was asked for 200 numbered lines
 * `MARK-nnn … END-nnn` (70–140 characters, a table after line 100) and the pty was resized while
 * the answer streamed (record-claude.cjs --resize-plan, 2026-12-05):
 *
 *   width        100x40 → 130 → 80 → 120 → 90 → 110 → 100 columns, every 4 s
 *   height       40 → 30 → 50 → 34 → 45 → 28 → 40 rows, every 4 s
 *   burst        window drags: five steps 100 ms apart (shrink, grow), a 50 ms shrink 118x50 → 90x36, jumps
 *   flap-height  100x40 ↔ 100x32 every 250 ms through the whole answer (134 before it ended)
 *   flap-both    100x40 ↔ 88x34 every 250 ms (129)
 *   flap-width   100x40 ↔ 120x40 every 250 ms (151)
 *
 * The transcript of every recording held all 200 markers once. The bytes are replayed into a headless
 * xterm with each resize applied by resizeKeepingBottom (what the renderer and the mirror call) at the
 * point the pty got it, and 10 / 50 ms earlier (the renderer resizes its xterm before main resizes the
 * pty, so a few ms of old-size output land after it). Result: no marker missing or left without a whole
 * copy in any of them. The control — xterm's plain resize, the code before 11-05 — still loses markers on
 * the height recordings, so the replay can see a loss.
 *
 * Duplicates are reported, not asserted: a width change leaves a copy at the old width in the scrollback
 * (Claude repaints only the screen — CLAUDE.md, rendering invariant 7), and Claude's own reply to a Stop
 * hook in the recording session can print a summary row. Numbers go to results/<METRICS_LABEL>/t366.json.
 *
 * Fixtures: cut before the recording session's Stop-hook exchange that followed the answer, window
 * titles dropped, home directory masked (resize-recordings/make-fixtures.cjs), gzipped — the
 * conversation is the prompt and the marker lines only. make-fixtures merges the output between two resizes into one chunk, so the
 * 10 / 50 ms runs can only move a resize to the start of that chunk here; on the raw recordings
 * (chunk by chunk, not committed) they gave the same: 0 missing, 0 broken.
 */

const FIXTURES = join(__dirname, 'fixtures', 'claude-337-markers')
const MARKERS = 200
const RECORDINGS = ['width', 'height', 'burst', 'flap-height', 'flap-both', 'flap-width'] as const
const HEIGHT_ONLY = new Set(['height', 'flap-height'])
const ANCHORED_RUNS: Array<{ mode: ReplayMode; earlyMs: number }> = [
    { mode: 'anchored', earlyMs: 0 },
    { mode: 'anchored', earlyMs: 10 },
    { mode: 'anchored', earlyMs: 50 }
]

interface Row {
    recording: string
    mode: ReplayMode
    earlyMs: number
    resizes: number
    missing: number[]
    broken: number[]
    dup: number
    fragments: number
}
const rows: Row[] = []

function summarize(recording: string, mode: ReplayMode, earlyMs: number, resizes: number, verdict: MarkerVerdict): Row {
    const row = { recording, mode, earlyMs, resizes, missing: verdict.missing, broken: verdict.broken, dup: verdict.dup.length, fragments: verdict.fragments }
    rows.push(row)
    test.info().annotations.push({ type: 'markers', description: JSON.stringify(row) })
    return row
}

test.afterAll(() => {
    const directory = join(__dirname, 'results', process.env.METRICS_LABEL ?? 'current')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 't366.json'), JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(), markers: MARKERS, rows }, null, 2) + '\n')
})

test('T366 the counter joins wrapped rows and finds a missing, a cut and a doubled marker', async () => {
    const term = new Terminal({ cols: 20, rows: 10, scrollback: 100, allowProposedApi: true })
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve))
    try {
        // MARK-002 is wrapped by the terminal across two rows; MARK-003 is cut; MARK-004 is absent; MARK-005 twice.
        await write('MARK-001 a END-001\r\nxxxxxxxxxxxxxxxMARK-002 b END-002\r\nMARK-003 c\r\nMARK-005 e END-005\r\nMARK-005 e END-005\r\nMARK-001~200 summary')
        expect(term.buffer.active.getLine(2)?.isWrapped).toBe(true)
        expect(markerVerdict(logicalText(term), 5)).toEqual({ missing: [4], broken: [3], dup: [5], fragments: 1 })
    } finally {
        term.dispose()
    }
})

for (const name of RECORDINGS) {
    test(`T366 ${name}: every marker survives the resizes (resizeKeepingBottom)`, async () => {
        const recording = loadRecording(join(FIXTURES, `${name}.jsonl.gz`))
        const resizes = recording.events.filter((event) => 'event' in event).length
        expect(resizes).toBeGreaterThan(0)
        // The resizes fell while the answer streamed — or the replay checks nothing.
        expect(resizesWhileStreaming(recording)).toBeGreaterThanOrEqual(Math.min(resizes, 6))
        for (const { mode, earlyMs } of ANCHORED_RUNS) {
            const row = summarize(name, mode, earlyMs, resizes, markerVerdict(await replayRecording(recording, mode, earlyMs), MARKERS))
            expect({ earlyMs, missing: row.missing, broken: row.broken }).toEqual({ earlyMs, missing: [], broken: [] })
        }
        // The control: plain resize (before 11-05). On height changes it must still lose lines, or this replay proves nothing.
        const plain = summarize(name, 'plain', 0, resizes, markerVerdict(await replayRecording(recording, 'plain'), MARKERS))
        if (HEIGHT_ONLY.has(name)) expect(plain.missing.length + plain.broken.length).toBeGreaterThan(0)
        // Reported only: no resize at all is not a clean reference (the bytes after a resize were drawn for the new size).
        summarize(name, 'none', 0, resizes, markerVerdict(await replayRecording(recording, 'none'), MARKERS))
    })
}
