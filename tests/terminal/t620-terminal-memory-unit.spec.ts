import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { REPO_ROOT } from './helpers'

/**
 * T620 — the terminal history the user scrolls keeps its 10,000 lines, and holding them stays bounded (perf-1218).
 * No Electron, no pty, no timing assertions: each probe runs @xterm/headless in its own `node --expose-gc` process
 * (fixtures/t620-xterm-memory.cjs) with the options TerminalView gives the renderer's xterm, and the spec checks
 * only what is deterministic — which lines are kept, that memory stops growing at the cap, that it scales with the
 * line count, and that dispose gives it back. Timings and the 10/50/100-session scale are t620-terminal-memory-perf.
 */

const PROBE = path.join(__dirname, 'fixtures/t620-xterm-memory.cjs')
const TERMINAL_VIEW = path.join(REPO_ROOT, 'src/renderer/src/components/TerminalView.tsx')
const MIRROR = path.join(REPO_ROOT, 'src/main/TerminalMirror.ts')
const DAEMON_PROTOCOL = path.join(REPO_ROOT, 'src/main/ptyDaemon/protocol.ts')

const USER_HISTORY_LINES = 10_000
const COLS = 80
const ROWS = 24
const BYTES_PER_CELL = 12

interface Bytes { arrayBuffers: number; heapUsed: number; rss: number }
interface Markers { count: number; first: number | null; last: number | null; gaps: number }
interface SingleResult {
    measured: {
        bufferLength: number
        fill: Bytes
        bytesPerScrollbackRow: { arrayBuffers: number; heapUsed: number } | null
        markers: Markers
        overflow?: { growthAfterFill: Bytes; bufferLength: number; markers: Markers }
        residualAfterDispose: Bytes
    }
}

function probe(config: Record<string, unknown>): SingleResult {
    const out = execFileSync(process.execPath, ['--expose-gc', PROBE, JSON.stringify(config)], {
        encoding: 'utf8',
        timeout: 60_000
    })
    return JSON.parse(out.trim().split('\n').pop() as string) as SingleResult
}

function sourceNumber(file: string, pattern: RegExp): number {
    const match = pattern.exec(fs.readFileSync(file, 'utf8'))
    if (!match) throw new Error(`${path.basename(file)}: ${pattern} not found`)
    return Number(match[1])
}

const rendererScrollback = sourceNumber(TERMINAL_VIEW, /new Terminal\(\{[\s\S]*?\bscrollback:\s*(\d+)/)

test.describe('T620 terminal history memory (unit)', () => {
    test('the renderer keeps at least 10,000 lines; the daemon mirror matches main’s mirror', () => {
        expect(rendererScrollback).toBeGreaterThanOrEqual(USER_HISTORY_LINES)
        const mirror = sourceNumber(MIRROR, /const MIRROR_SCROLLBACK = (\d+)/)
        const daemon = sourceNumber(DAEMON_PROTOCOL, /export const PTY_DAEMON_SCROLLBACK = (\d+)/)
        expect(daemon).toBe(mirror)
        expect(mirror).toBeLessThanOrEqual(rendererScrollback)
    })

    test('a full buffer holds exactly the last lines, and writing on past the cap neither loses order nor grows memory', () => {
        const capacity = ROWS + rendererScrollback
        const lines = capacity + 500
        const overflowLines = 3000
        const result = probe({ cols: COLS, rows: ROWS, scrollback: rendererScrollback, lines, overflowLines })
        const m = result.measured

        expect(m.bufferLength).toBe(capacity)
        // The cursor waits on the blank row under the last line, so one row of the capacity carries no marker.
        expect(m.markers).toEqual({ count: capacity - 1, first: lines - (capacity - 1) + 1, last: lines, gaps: 0 })

        expect(m.overflow?.bufferLength).toBe(capacity)
        expect(m.overflow?.markers).toEqual({
            count: capacity - 1,
            first: lines + overflowLines - (capacity - 1) + 1,
            last: lines + overflowLines,
            gaps: 0
        })
        expect(m.overflow!.growthAfterFill.arrayBuffers).toBeLessThanOrEqual(m.fill.arrayBuffers * 0.05)

        // A row costs its width in 12-byte cells whatever it holds; the band leaves room for xterm's own bookkeeping.
        const perRow = m.bytesPerScrollbackRow!.arrayBuffers
        expect(perRow).toBeGreaterThanOrEqual(COLS * BYTES_PER_CELL * 0.9)
        expect(perRow).toBeLessThanOrEqual(COLS * BYTES_PER_CELL * 1.5)

        expect(m.residualAfterDispose.arrayBuffers).toBeLessThanOrEqual(m.fill.arrayBuffers * 0.1)
    })

    test('memory scales with the kept line count (the probe’s own control)', () => {
        const small = probe({ cols: COLS, rows: ROWS, scrollback: 1000, lines: 1000 + ROWS })
        const large = probe({ cols: COLS, rows: ROWS, scrollback: 10_000, lines: 10_000 + ROWS })
        const ratio = large.measured.fill.arrayBuffers / small.measured.fill.arrayBuffers
        expect(ratio).toBeGreaterThanOrEqual(8)
        expect(ratio).toBeLessThanOrEqual(11)
    })

    test('a short line costs the same as a full one — memory follows width, not content', () => {
        const full = probe({ cols: COLS, rows: ROWS, scrollback: 2000, lines: 2000 + ROWS, kind: 'full' })
        const short = probe({ cols: COLS, rows: ROWS, scrollback: 2000, lines: 2000 + ROWS, kind: 'short' })
        const ratio = short.measured.fill.arrayBuffers / full.measured.fill.arrayBuffers
        expect(ratio).toBeGreaterThanOrEqual(0.9)
        expect(ratio).toBeLessThanOrEqual(1.1)
    })
})
