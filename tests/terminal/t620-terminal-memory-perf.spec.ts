import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { saveMetrics } from './helpers'

/**
 * T620 — what terminal history costs at 100/200 columns and 2,000/10,000 lines, and at 10/50/100 sessions (perf-1218).
 * Opt-in: TERM_MEM_PERF=1 npx playwright test tests/terminal/t620-terminal-memory-perf.spec.ts (about 1–2 minutes).
 *
 * Every configuration is its own `node --expose-gc` process (fixtures/t620-xterm-memory.cjs), one after another, so
 * no configuration starts on another's heap and a large one cannot pile on top of the rest. @xterm/headless with
 * TerminalView's options: the buffer core is the renderer's, the DOM renderer and addons are not here.
 *
 * Every number carries `source`: `measured` (this run, buffer only) or `estimate` (per-row bytes measured here × the
 * row count × sessions — a multi-session run that would pass TERM_MEM_BUDGET_MB is not started). What a hidden tab
 * costs in the real renderer (DOM, addons, React) is t620-hidden-tabs-perf, in the app.
 *
 *   TERM_MEM_REPEATS=3      processes per single configuration (timings are their median; memory must agree)
 *   TERM_MEM_BUDGET_MB=512  largest multi-session buffer total that is actually allocated
 *   T620_OUT=<dir>          also write t620-terminal-memory.json there
 */

const RUN = process.env.TERM_MEM_PERF === '1'
const REPEATS = Number(process.env.TERM_MEM_REPEATS ?? 3)
const BUDGET_BYTES = Number(process.env.TERM_MEM_BUDGET_MB ?? 512) * 1024 * 1024
const PROBE = path.join(__dirname, 'fixtures/t620-xterm-memory.cjs')

const ROWS = 40
const RENDERER_SCROLLBACK = 10_000
const MIRROR_SCROLLBACK = 2000
const WIDTHS = [100, 200]
const LINE_COUNTS = [2000, 10_000]
const SESSION_COUNTS = [10, 50, 100]
const REFLOW_STEP = 20
const SMALL_WRITES = 500

interface Bytes { arrayBuffers: number; heapUsed: number; rss: number }
type Json = Record<string, unknown>

function probe(config: Json): Json {
    const out = execFileSync(process.execPath, ['--expose-gc', PROBE, JSON.stringify(config)], {
        encoding: 'utf8',
        timeout: 300_000,
        maxBuffer: 16 * 1024 * 1024
    })
    return JSON.parse(out.trim().split('\n').pop() as string) as Json
}

function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
}

function mib(bytes: number): number {
    return Math.round((bytes / 1024 / 1024) * 100) / 100
}

function at(object: unknown, ...keys: string[]): number {
    let value: unknown = object
    for (const key of keys) value = (value as Json)[key]
    return value as number
}

test.describe('T620 terminal history memory (opt-in perf)', () => {
    test.skip(!RUN, 'opt-in: TERM_MEM_PERF=1')
    test.setTimeout(30 * 60_000)

    test('single buffers, then 10/50/100 sessions', () => {
        expect(Number.isSafeInteger(REPEATS) && REPEATS > 0, 'TERM_MEM_REPEATS must be a positive integer').toBe(true)
        expect(Number.isFinite(BUDGET_BYTES) && BUDGET_BYTES >= 0, 'invalid TERM_MEM_BUDGET_MB').toBe(true)
        const singles: Json[] = []
        const perRow = new Map<number, { arrayBuffers: number; heapUsed: number }>()

        for (const cols of WIDTHS) {
            for (const lines of LINE_COUNTS) {
                for (const kind of ['full', 'short']) {
                    const config = {
                        cols, rows: ROWS, scrollback: RENDERER_SCROLLBACK, lines, kind,
                        overflowLines: kind === 'full' ? 2000 : 0,
                        smallWrites: SMALL_WRITES,
                        reflowTo: cols - REFLOW_STEP
                    }
                    const runs = Array.from({ length: REPEATS }, () => probe(config))
                    const m = runs.map(run => run.measured as Json)
                    const fill = m.map(x => at(x, 'fill', 'arrayBuffers'))
                    expect(Math.max(...fill) - Math.min(...fill), 'memory is the same in every process').toBeLessThanOrEqual(fill[0] * 0.02)
                    expect(at(m[0], 'markers', 'gaps')).toBe(0)
                    const row = {
                        source: 'measured',
                        what: 'renderer-like buffer (@xterm/headless, TerminalView options)',
                        cols, lines, kind, scrollback: RENDERER_SCROLLBACK,
                        bufferLength: at(m[0], 'bufferLength'),
                        fillMiB: { arrayBuffers: mib(fill[0]), heapUsed: mib(at(m[0], 'fill', 'heapUsed')) },
                        bytesPerScrollbackRow: m[0].bytesPerScrollbackRow,
                        fillMsMedian: median(m.map(x => at(x, 'fillMs'))),
                        linesPerSecondMedian: Math.round(median(m.map(x => at(x, 'linesPerSecond')))),
                        overflowGrowthArrayBuffers: kind === 'full' ? at(m[0], 'overflow', 'growthAfterFill', 'arrayBuffers') : null,
                        overflowReachedCap: kind === 'full' ? lines + 2000 >= ROWS + RENDERER_SCROLLBACK : null,
                        smallWriteBatchedMicrosMedian: median(m.map(x => at(x, 'smallWrites', 'batchedMicrosPerWrite'))),
                        smallWriteCallbackMicrosMedian: median(m.map(x => at(x, 'smallWrites', 'callbackMicros', 'median'))),
                        reflow: {
                            to: cols - REFLOW_STEP,
                            msMedian: median(m.map(x => at(x, 'reflow', 'ms'))),
                            backMsMedian: median(m.map(x => at(x, 'reflow', 'backMs'))),
                            markersKeptAfterNarrowing: at(m[0], 'reflow', 'markersAfter', 'count'),
                            markersBefore: at(m[0], 'reflow', 'markersBefore', 'count')
                        },
                        residualAfterDisposeArrayBuffers: at(m[0], 'residualAfterDispose', 'arrayBuffers')
                    }
                    singles.push(row)
                    if (kind === 'full' && lines === RENDERER_SCROLLBACK) perRow.set(cols, m[0].bytesPerScrollbackRow as { arrayBuffers: number; heapUsed: number })
                }
            }
        }

        const mirrors: Json[] = WIDTHS.map(cols => {
            const m = probe({ cols, rows: ROWS, scrollback: MIRROR_SCROLLBACK, lines: MIRROR_SCROLLBACK + ROWS }).measured as Json
            return {
                source: 'measured',
                what: 'main-process mirror depth (TerminalMirror MIRROR_SCROLLBACK), same again in the daemon when it is on',
                cols, scrollback: MIRROR_SCROLLBACK,
                fillMiB: { arrayBuffers: mib(at(m, 'fill', 'arrayBuffers')), heapUsed: mib(at(m, 'fill', 'heapUsed')) }
            }
        })

        const sessions: Json[] = []
        for (const count of SESSION_COUNTS) {
            for (const cols of WIDTHS) {
                for (const lines of LINE_COUNTS) {
                    const row = perRow.get(cols)!
                    const kept = Math.min(lines, RENDERER_SCROLLBACK)
                    const estimate = (row.arrayBuffers + row.heapUsed) * kept * count
                    const base = { count, cols, lines, rendererBufferEstimateMiB: mib(estimate) }
                    if (estimate > BUDGET_BYTES) {
                        sessions.push({ ...base, source: 'estimate', note: `over TERM_MEM_BUDGET_MB — not allocated` })
                        continue
                    }
                    const m = probe({ mode: 'multi', count, cols, rows: ROWS, scrollback: RENDERER_SCROLLBACK, lines }).measured as Json
                    const total = m.total as Bytes
                    sessions.push({
                        ...base,
                        source: 'measured',
                        totalMiB: { arrayBuffers: mib(total.arrayBuffers), heapUsed: mib(total.heapUsed), rss: mib(total.rss) },
                        fillMs: at(m, 'fillMs'),
                        residualAfterDisposeMiB: mib(at(m, 'residualAfterDispose', 'arrayBuffers'))
                    })
                }
            }
        }

        const result = {
            node: process.version,
            repeats: REPEATS,
            budgetMiB: mib(BUDGET_BYTES),
            notes: [
                'measured = @xterm/headless buffer in a fresh node process after gc; the renderer adds DOM rows for the visible screen, addons and React (not here)',
                'estimate = measured bytes per kept row (arrayBuffers + heapUsed, full-width lines at 10,000) × kept rows × sessions',
                'smallWriteCallbackMicros is mostly the setTimeout before xterm parses; smallWriteBatchedMicros is the parse work',
                'overflowGrowth is 0-ish only where overflowReachedCap: below the cap the buffer is still growing, as it should',
                'reflow narrows the buffer (after the overflow writes) by 20 columns: full-width lines wrap, the buffer stays capped, so the oldest lines are dropped — markersKeptAfterNarrowing'
            ],
            singles,
            mirrors,
            sessions
        }
        saveMetrics('t620-terminal-memory', result)
        if (process.env.T620_OUT) {
            fs.mkdirSync(process.env.T620_OUT, { recursive: true })
            fs.writeFileSync(path.join(process.env.T620_OUT, 't620-terminal-memory.json'), JSON.stringify(result, null, 2))
        }
    })
})
