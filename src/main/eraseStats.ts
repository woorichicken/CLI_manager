/**
 * Per-terminal 60-second sliding-window counts of cursor-move and erase CSI sequences.
 *
 * Pure numbers only — never stores terminal bytes or text. Attached to TerminalMirror's
 * headless xterm parser (every handler returns `false`, so rendering is unchanged) and
 * surfaced in feedback reports (a ` · 60s …` tail on the `resized` event and `FeedbackTerminalState.eraseStats`)
 * to distinguish TUI over-erasure (C2) from width-reflow drift (C1).
 */

export const ERASE_STATS_WINDOW_SECONDS = 60
const MAX_UINT32 = 0xffff_ffff

function clampCount(n: number): number {
    if (!(n > 0)) return 1
    return n > MAX_UINT32 ? MAX_UINT32 : Math.floor(n)
}

export interface EraseStatsSnapshot {
    windowSec: number
    /** Terminal size during the window (latest active bucket, or current size if idle). */
    cols: number
    rows: number
    /** Earliest active size in the window when size changed within 60s; otherwise equals cols/rows. */
    fromCols: number
    fromRows: number
    /** CSI n A (CUU) count and maximum n (omitted/0 counts as 1 per VT100). */
    cuuCount: number
    cuuMax: number
    /** CSI n B (CUD) maximum n (omitted/0 counts as 1 per VT100). */
    cudMax: number
    /** CSI Ps K (EL — Erase in Line) counts for Ps = 0, 1, 2. */
    el: [number, number, number]
    /** CSI Ps J (ED — Erase in Display) counts for Ps = 0, 1, 2, 3. */
    ed: [number, number, number, number]
}

/**
 * Fixed-size 60-second ring of per-second numeric buckets.
 * O(1) per CSI sequence with zero heap allocations after construction (~3 KB per terminal).
 */
export class EraseStatsWindow {
    private readonly sec = new Float64Array(ERASE_STATS_WINDOW_SECONDS).fill(-1)
    private readonly cuuCount = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly cuuMax = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly cudMax = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly el0 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly el1 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly el2 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly ed0 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly ed1 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly ed2 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly ed3 = new Uint32Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly cols = new Uint16Array(ERASE_STATS_WINDOW_SECONDS)
    private readonly rows = new Uint16Array(ERASE_STATS_WINDOW_SECONDS)

    private bucket(nowMs: number, cols: number, rows: number): number {
        const s = Math.floor(nowMs / 1000)
        const idx = ((s % ERASE_STATS_WINDOW_SECONDS) + ERASE_STATS_WINDOW_SECONDS) % ERASE_STATS_WINDOW_SECONDS
        // Note: if the wall clock steps backward by an exact multiple of 60s, this slot
        // resets and drops that single second's counts; acceptable for diagnostic counters.
        if (this.sec[idx] !== s) {
            this.sec[idx] = s
            this.cuuCount[idx] = 0
            this.cuuMax[idx] = 0
            this.cudMax[idx] = 0
            this.el0[idx] = 0
            this.el1[idx] = 0
            this.el2[idx] = 0
            this.ed0[idx] = 0
            this.ed1[idx] = 0
            this.ed2[idx] = 0
            this.ed3[idx] = 0
        }
        this.cols[idx] = cols
        this.rows[idx] = rows
        return idx
    }

    /** Clears all buckets (used after restoring saved scrollback or restarting a pty in place). */
    reset(): void {
        this.sec.fill(-1)
    }

    recordCuu(n: number, nowMs: number, cols: number, rows: number): void {
        const count = clampCount(n)
        const idx = this.bucket(nowMs, cols, rows)
        this.cuuCount[idx]++
        if (count > this.cuuMax[idx]) this.cuuMax[idx] = count
    }

    recordCud(n: number, nowMs: number, cols: number, rows: number): void {
        const count = clampCount(n)
        const idx = this.bucket(nowMs, cols, rows)
        if (count > this.cudMax[idx]) this.cudMax[idx] = count
    }

    recordEl(param: number, nowMs: number, cols: number, rows: number): void {
        if (param !== 0 && param !== 1 && param !== 2) return
        const idx = this.bucket(nowMs, cols, rows)
        if (param === 0) this.el0[idx]++
        else if (param === 1) this.el1[idx]++
        else this.el2[idx]++
    }

    recordEd(param: number, nowMs: number, cols: number, rows: number): void {
        if (param !== 0 && param !== 1 && param !== 2 && param !== 3) return
        const idx = this.bucket(nowMs, cols, rows)
        if (param === 0) this.ed0[idx]++
        else if (param === 1) this.ed1[idx]++
        else if (param === 2) this.ed2[idx]++
        else this.ed3[idx]++
    }

    snapshot(nowMs: number, currentCols: number, currentRows: number): EraseStatsSnapshot {
        const nowSec = Math.floor(nowMs / 1000)
        let cuuCount = 0
        let cuuMax = 0
        let cudMax = 0
        let el0 = 0
        let el1 = 0
        let el2 = 0
        let ed0 = 0
        let ed1 = 0
        let ed2 = 0
        let ed3 = 0
        let earliestSec = Infinity
        let latestSec = -Infinity
        let fromCols = currentCols
        let fromRows = currentRows
        let toCols = currentCols
        let toRows = currentRows

        for (let i = 0; i < ERASE_STATS_WINDOW_SECONDS; i++) {
            const s = this.sec[i]
            if (s < 0) continue
            const age = nowSec - s
            if (age < 0 || age >= ERASE_STATS_WINDOW_SECONDS) continue
            cuuCount += this.cuuCount[i]
            if (this.cuuMax[i] > cuuMax) cuuMax = this.cuuMax[i]
            if (this.cudMax[i] > cudMax) cudMax = this.cudMax[i]
            el0 += this.el0[i]
            el1 += this.el1[i]
            el2 += this.el2[i]
            ed0 += this.ed0[i]
            ed1 += this.ed1[i]
            ed2 += this.ed2[i]
            ed3 += this.ed3[i]
            if (s < earliestSec) {
                earliestSec = s
                fromCols = this.cols[i]
                fromRows = this.rows[i]
            }
            if (s > latestSec) {
                latestSec = s
                toCols = this.cols[i]
                toRows = this.rows[i]
            }
        }

        return {
            windowSec: ERASE_STATS_WINDOW_SECONDS,
            cols: toCols,
            rows: toRows,
            fromCols,
            fromRows,
            cuuCount,
            cuuMax,
            cudMax,
            el: [el0, el1, el2],
            ed: [ed0, ed1, ed2, ed3]
        }
    }
}

/** True when at least one tracked CSI sequence occurred inside the 60s window. */
export function hasEraseStats(stats: EraseStatsSnapshot): boolean {
    return stats.cuuCount > 0 || stats.cudMax > 0
        || stats.el[0] > 0 || stats.el[1] > 0 || stats.el[2] > 0
        || stats.ed[0] > 0 || stats.ed[1] > 0 || stats.ed[2] > 0 || stats.ed[3] > 0
}

/** One-line human-readable summary of recent control sequences (numbers only). */
export function formatEraseStats(stats: EraseStatsSnapshot): string {
    const size = stats.fromCols !== stats.cols || stats.fromRows !== stats.rows
        ? `${stats.fromCols}x${stats.fromRows}→${stats.cols}x${stats.rows}`
        : `${stats.cols}x${stats.rows}`
    return `${stats.windowSec}s ${size} cuu=${stats.cuuCount}(max ${stats.cuuMax}) cudMax=${stats.cudMax} EL=${stats.el[0]}/${stats.el[1]}/${stats.el[2]} ED=${stats.ed[0]}/${stats.ed[1]}/${stats.ed[2]}/${stats.ed[3]}`
}

/**
 * Compact one-line tail appended to a `resized` event detail.
 * Returns undefined when all counters are 0 so idle resizes stay short,
 * and omits `cols×rows` when it already matches the resize's starting size.
 */
export function formatEraseStatsForResize(stats: EraseStatsSnapshot, preCols: number, preRows: number): string | undefined {
    if (!hasEraseStats(stats)) return undefined
    const counts = `cuu=${stats.cuuCount}(max ${stats.cuuMax}) cudMax=${stats.cudMax} EL=${stats.el[0]}/${stats.el[1]}/${stats.el[2]} ED=${stats.ed[0]}/${stats.ed[1]}/${stats.ed[2]}/${stats.ed[3]}`
    const sizeMatches = stats.fromCols === preCols && stats.fromRows === preRows && stats.cols === preCols && stats.rows === preRows
    if (sizeMatches) return `${stats.windowSec}s ${counts}`
    const size = stats.fromCols !== stats.cols || stats.fromRows !== stats.rows
        ? `${stats.fromCols}x${stats.fromRows}→${stats.cols}x${stats.rows}`
        : `${stats.cols}x${stats.rows}`
    return `${stats.windowSec}s ${size} ${counts}`
}
