import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { Terminal } from '@xterm/headless'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TerminalEventLog } from '../../src/main/TerminalEventLog'
import { EraseStatsWindow } from '../../src/main/eraseStats'
import { buildFeedbackTerminalContext } from '../../src/main/feedbackTerminalContext'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'
import { terminalExtra, withTerminalEvents } from '../../src/renderer/src/components/Feedback/terminalContext'
import type { TerminalManager } from '../../src/main/TerminalManager'

/**
 * T364 — A2 (control sequence stats) + A3 (resize buffer length/baseY delta), unit without Electron.
 *
 * Uses a real TerminalMirror (headless xterm) over a fake TerminalManager and fake clock:
 *  - Known CSI bytes produce exact 60s window counts (CUU, CUD, EL 0/1/2, ED 0/1/2/3, cols×rows).
 *  - Entries expire after 60s (checked at 61s with fake clock).
 *  - Resize folds pre-resize 60s stats (when non-zero) onto `resized` detail after `len`/`baseY`
 *    deltas, preserving drag-start stats and start→end lengths across coalescing, and keeping
 *    drag-start + first `scrollback-erased` inside EVENTS_PER_TERMINAL.
 *  - `seed()` and in-place restart (`created`) reset erase stats so only live output is counted.
 *  - Oversized CUU/CUD params clamp to Uint32 max rather than wrapping to 0.
 *  - Neither stats nor events ever contain terminal text (sentinel appears 0 times).
 *  - Rendering buffer is identical to a bare headless xterm without CSI handlers (replaying e6-rows).
 */

const ESC = '\x1b'
const E6_FIXTURE = join(__dirname, 'fixtures', 'resize-recordings', 'e6-rows.jsonl')

type FixtureRecord =
    | { meta: true; cols: number; rows: number }
    | { t: number; d: string }
    | { t: number; event: 'resize'; cols: number; rows: number }

function fakeTerminals(cols = 80, rows = 24) {
    const events = new EventEmitter()
    let size = { cols, rows }
    events.on('created', (_id: string, c: number, r: number) => {
        size = { cols: c, rows: r }
    })
    events.on('resized', (_id: string, c: number, r: number) => {
        size = { cols: c, rows: r }
    })
    return {
        events,
        getSize: () => size,
        hasTerminal: () => true
    }
}

function dumpBuffer(term: Terminal): string[] {
    const buffer = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    return lines
}

test.describe('T364 erase-stats (A2) and resize buffer delta (A3) units', () => {
    test('counts known CSI sequences accurately and keeps CSI 3J scrollback-erased hook', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(103, 43)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)
        const erasedIds: string[] = []
        mirror.onScrollbackErased = (id) => erasedIds.push(id)

        terminals.events.emit('created', 's1', 103, 43)
        // Known bytes:
        // - ESC[5A (CUU 5), ESC[A (CUU default 1) => cuuCount=2, cuuMax=5
        // - ESC[3B (CUD 3), ESC[B (CUD default 1) => cudMax=3
        // - ESC[K (EL 0), ESC[1K (EL 1), ESC[2K x3 (EL 2 = 3)
        // - ESC[J (ED 0), ESC[1J (ED 1), ESC[2J (ED 2), ESC[3J (ED 3)
        // - ESC[?2J (private DECSED) must NOT be counted as plain ED
        const payload = [
            'line1\r\nline2\r\nline3\r\nline4\r\nline5\r\n',
            `${ESC}[5A`,
            `${ESC}[A`,
            `${ESC}[3B`,
            `${ESC}[B`,
            `${ESC}[K`,
            `${ESC}[1K`,
            `${ESC}[2K${ESC}[2K${ESC}[2K`,
            `${ESC}[J`,
            `${ESC}[1J`,
            `${ESC}[2J`,
            `${ESC}[3J`,
            `${ESC}[?2J`
        ].join('')

        terminals.events.emit('output', 's1', payload)
        await mirror.flush('s1')

        const stats = mirror.eraseStats('s1')
        expect(stats).toEqual({
            windowSec: 60,
            cols: 103,
            rows: 43,
            fromCols: 103,
            fromRows: 43,
            cuuCount: 2,
            cuuMax: 5,
            cudMax: 3,
            el: [1, 1, 3],
            ed: [1, 1, 1, 1]
        })
        expect(mirror.eraseStatsSummary('s1')).toBe('60s 103x43 cuu=2(max 5) cudMax=3 EL=1/1/3 ED=1/1/1/1')
        expect(erasedIds).toEqual(['s1'])
        mirror.disposeAll()
    })

    test('expires buckets older than 60s on a fake clock (checked at 59s and 61s)', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(100, 30)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)

        terminals.events.emit('created', 's1', 100, 30)
        // Batch 1 at t = 0s
        terminals.events.emit('output', 's1', `${ESC}[9A${ESC}[4B${ESC}[2K${ESC}[2K${ESC}[J`)
        await mirror.flush('s1')

        // Batch 2 at t = 30s
        now += 30_000
        terminals.events.emit('output', 's1', `${ESC}[2A${ESC}[1K`)
        await mirror.flush('s1')

        // At t = 59s: both batches are within 60s
        now += 29_000
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 2,
            cuuMax: 9,
            cudMax: 4,
            el: [0, 1, 2],
            ed: [1, 0, 0, 0]
        })

        // At t = 61s: batch 1 (61s old) dropped out; batch 2 (31s old) remains
        now += 2_000
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 1,
            cuuMax: 2,
            cudMax: 0,
            el: [0, 1, 0],
            ed: [0, 0, 0, 0]
        })

        // At t = 91s: batch 2 (61s old) also dropped out
        now += 30_000
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 0,
            cuuMax: 0,
            cudMax: 0,
            el: [0, 0, 0],
            ed: [0, 0, 0, 0]
        })
        mirror.disposeAll()
    })

    test('folds pre-resize erase stats into resized detail, keeps drag-start stats across coalescing, and omits all-zero tail (F1)', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(80, 10)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)
        const log = new TerminalEventLog(terminals as unknown as TerminalManager, () => now, { resizeSource: 'mirror' })
        mirror.onResized = (id, info) => log.recordResize(id, info.cols, info.rows, info.delta, info.eraseStats)

        terminals.events.emit('created', 's1', 80, 10)
        // Write 20 wrapped lines (each 110 chars -> 2 rows at 80 cols, 1 row at 120 cols)
        // so widening 80 -> 100 -> 120 reflows and shrinks buffer.active.length & baseY.
        const wrapped = Array.from({ length: 20 }, (_, i) => `row-${String(i).padStart(2, '0')}-${'x'.repeat(103)}`).join('\r\n') + '\r\n'
        terminals.events.emit('output', 's1', wrapped + `${ESC}[5A${ESC}[2K${ESC}[2K${ESC}[2K${ESC}[J`)
        await mirror.flush('s1')

        const mirrorTerm = (mirror as unknown as { mirrors: Map<string, { term: Terminal }> }).mirrors.get('s1')!.term
        const lenBefore = mirrorTerm.buffer.active.length
        const baseYBefore = mirrorTerm.buffer.active.baseY

        // Rapid drag: 80x10 -> 100x10, mid-drag CSI output, then 100x10 -> 120x10 within 400ms.
        // Must coalesce into ONE resized record preserving drag-start stats (not mid-drag stats).
        now += 1000
        terminals.events.emit('resized', 's1', 100, 10)
        now += 100
        terminals.events.emit('output', 's1', `${ESC}[9A${ESC}[2K`)
        await mirror.flush('s1')
        now += 100
        terminals.events.emit('resized', 's1', 120, 10)

        const lenAfter = mirrorTerm.buffer.active.length
        const baseYAfter = mirrorTerm.buffer.active.baseY
        expect(lenAfter).toBeLessThan(lenBefore)
        expect(baseYAfter).toBeLessThan(baseYBefore)

        const events = log.events('s1')
        expect(events.map((e) => e.kind)).toEqual(['started', 'resized'])
        expect(events[1]).toMatchObject({
            kind: 'resized',
            detail: `80x10→120x10 len ${lenBefore}→${lenAfter} baseY ${baseYBefore}→${baseYAfter} · 60s cuu=1(max 5) cudMax=0 EL=0/0/3 ED=1/0/0/0`,
            count: 2
        })

        // After 61s all CSI counts expire: a resize with all-zero stats omits the ` · 60s …` tail.
        now += 61_000
        const lenBefore2 = mirrorTerm.buffer.active.length
        const baseYBefore2 = mirrorTerm.buffer.active.baseY
        terminals.events.emit('resized', 's1', 120, 14)
        const lenAfter2 = mirrorTerm.buffer.active.length
        const baseYAfter2 = mirrorTerm.buffer.active.baseY

        const events2 = log.events('s1')
        expect(events2.map((e) => e.kind)).toEqual(['started', 'resized', 'resized'])
        expect(events2[2]).toMatchObject({
            kind: 'resized',
            detail: `120x10→120x14 len ${lenBefore2}→${lenAfter2} baseY ${baseYBefore2}→${baseYAfter2}`
        })
        expect(events2[2].detail).not.toContain('60s')
        expect(events2[2].count).toBeUndefined()
        mirror.disposeAll()
    })

    test('vertical drag interleaved with scrollback-erased keeps drag-start and first scrollback-erased within EVENTS_PER_TERMINAL (F1)', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(100, 40)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)
        const log = new TerminalEventLog(terminals as unknown as TerminalManager, () => now, { resizeSource: 'mirror' })
        mirror.onScrollbackErased = (id) => log.record(id, 'scrollback-erased')
        mirror.onResized = (id, info) => log.recordResize(id, info.cols, info.rows, info.delta, info.eraseStats)

        terminals.events.emit('created', 's1', 100, 40)
        terminals.events.emit('output', 's1', `${ESC}[4A${ESC}[2K`)
        await mirror.flush('s1')

        // 13 vertical drag steps with a CSI 3J (scrollback-erased) between each frame:
        // folded: 1 started + 13 * 2 = 27 <= 30 (all preserved);
        // separate erase-stats would be 1 + 13 * 3 = 40 > 30 (evicts started, first resized, first scrollback-erased).
        for (let i = 1; i <= 13; i++) {
            now += 30
            terminals.events.emit('resized', 's1', 100, 40 - i)
            now += 10
            terminals.events.emit('output', 's1', `${ESC}[3J`)
            await mirror.flush('s1')
        }

        const events = log.events('s1')
        expect(events).toHaveLength(27)
        expect(events[0].kind).toBe('started')
        expect(events[1].kind).toBe('resized')
        expect(events[1].detail).toContain('100x40→100x39')
        expect(events[1].detail).toContain(' · 60s cuu=1(max 4)')
        expect(events[2].kind).toBe('scrollback-erased')
        mirror.disposeAll()
    })

    test('resets erase stats after seed() and after in-place restart so only live program output is counted (F2)', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(80, 24)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)

        // Restored history contains CSI moves/erases, plus seed() itself writes ESC[2J for the marker.
        const savedHistory = `old line\r\n${ESC}[7A${ESC}[2K${ESC}[2Jrestored\r\n`
        await mirror.seed('s1', { cols: 80, rows: 24 }, savedHistory, '── Restored ──\r\n')

        // Immediately after seed(): stats must be all zero (neither saved history nor seed's 2J counted).
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 0,
            cuuMax: 0,
            cudMax: 0,
            el: [0, 0, 0],
            ed: [0, 0, 0, 0]
        })

        // After pty starts and emits live output, only the live output is counted.
        terminals.events.emit('created', 's1', 80, 24)
        terminals.events.emit('output', 's1', `${ESC}[3A${ESC}[2K`)
        await mirror.flush('s1')
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 1,
            cuuMax: 3,
            el: [0, 0, 1],
            ed: [0, 0, 0, 0]
        })

        // In-place restart within 60s: `created` on the same mirror resets the previous run's stats.
        now += 5_000
        terminals.events.emit('exited', 's1', { by: 'program', exitCode: 0 })
        terminals.events.emit('created', 's1', 80, 24)
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 0,
            cuuMax: 0,
            cudMax: 0,
            el: [0, 0, 0],
            ed: [0, 0, 0, 0]
        })

        // Only output from the restarted run is counted.
        terminals.events.emit('output', 's1', `${ESC}[2B${ESC}[J`)
        await mirror.flush('s1')
        expect(mirror.eraseStats('s1')).toMatchObject({
            cuuCount: 0,
            cuuMax: 0,
            cudMax: 2,
            el: [0, 0, 0],
            ed: [1, 0, 0, 0]
        })
        mirror.disposeAll()
    })

    test('clamps oversized CUU/CUD parameters to Uint32 max instead of wrapping to 0 (F4)', () => {
        const win = new EraseStatsWindow()
        const now = Date.parse('2026-12-05T10:00:00Z')
        win.recordCuu(4294967296, now, 80, 24)
        win.recordCud(4294967296 * 2, now, 80, 24)
        expect(win.snapshot(now, 80, 24)).toMatchObject({
            cuuCount: 1,
            cuuMax: 0xffff_ffff,
            cudMax: 0xffff_ffff
        })
    })

    test('never leaks terminal output text into stats, events, or feedback diagnostics', async () => {
        let now = Date.parse('2026-12-05T10:00:00Z')
        const sentinel = 'T364_SENTINEL_NEVER_APPEARS_IN_STATS_9f8e7d'
        const terminals = fakeTerminals(80, 24)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)
        const log = new TerminalEventLog(terminals as unknown as TerminalManager, () => now, { resizeSource: 'mirror' })
        mirror.onScrollbackErased = (id) => log.record(id, 'scrollback-erased')
        mirror.onResized = (id, info) => log.recordResize(id, info.cols, info.rows, info.delta, info.eraseStats)

        terminals.events.emit('created', 's1', 80, 24)
        terminals.events.emit('output', 's1', `${sentinel}\r\n${ESC}[4A${ESC}[2K${sentinel}${ESC}[J${ESC}[3J`)
        await mirror.flush('s1')
        now += 1000
        terminals.events.emit('resized', 's1', 100, 24)

        const ctx = await buildFeedbackTerminalContext('s1', {
            terminals,
            mirror,
            log,
            agentStatus: () => 'running',
            mask: {}
        })
        expect(ctx.terminal).not.toBeNull()
        expect(ctx.terminal!.eraseStats).toBe('60s 80x24 cuu=1(max 4) cudMax=0 EL=0/0/1 ED=1/0/0/1')

        const diagnostics = withTerminalEvents(null, ctx)
        const extra = terminalExtra({ sessionId: 's1', source: 'picked' }, ctx) as { terminal: Record<string, unknown> }
        expect(extra.terminal.eraseStats).toBe('60s 80x24 cuu=1(max 4) cudMax=0 EL=0/0/1 ED=1/0/0/1')

        // Sentinel must occur 0 times across stats, events, and diagnostics logs (only recentLines holds masked screen text).
        expect(JSON.stringify(mirror.eraseStats('s1'))).not.toContain(sentinel)
        expect(mirror.eraseStatsSummary('s1')).not.toContain(sentinel)
        expect(JSON.stringify(log.events('s1'))).not.toContain(sentinel)
        expect(ctx.terminal!.eraseStats).not.toContain(sentinel)
        expect(JSON.stringify(diagnostics?.logs ?? [])).not.toContain(sentinel)
        mirror.disposeAll()
    })

    test('rendering result matches bare headless xterm without CSI handlers on real e6-rows recording', async () => {
        const records = readFileSync(E6_FIXTURE, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as FixtureRecord)
        const [meta, ...rest] = records
        if (!('meta' in meta)) throw new Error('e6-rows fixture has no meta line')

        let now = Date.parse('2026-12-05T10:00:00Z')
        const terminals = fakeTerminals(meta.cols, meta.rows)
        const mirror = new TerminalMirror(terminals as unknown as TerminalManager, () => now)
        const bare = new Terminal({ cols: meta.cols, rows: meta.rows, scrollback: 2000, scrollOnEraseInDisplay: true, allowProposedApi: true })

        terminals.events.emit('created', 'e6', meta.cols, meta.rows)
        for (const record of rest) {
            if ('event' in record) {
                now += 100
                terminals.events.emit('resized', 'e6', record.cols, record.rows)
                resizeKeepingBottom(bare, record.cols, record.rows)
            } else if ('d' in record) {
                now += 100
                terminals.events.emit('output', 'e6', record.d)
                await mirror.flush('e6')
                await new Promise<void>((resolve) => bare.write(record.d, resolve))
            }
        }

        const mirrorTerm = (mirror as unknown as { mirrors: Map<string, { term: Terminal }> }).mirrors.get('e6')!.term
        expect(dumpBuffer(mirrorTerm)).toEqual(dumpBuffer(bare))
        expect(mirrorTerm.buffer.active.length).toBe(bare.buffer.active.length)
        expect(mirrorTerm.buffer.active.baseY).toBe(bare.buffer.active.baseY)
        expect(mirrorTerm.buffer.active.cursorX).toBe(bare.buffer.active.cursorX)
        expect(mirrorTerm.buffer.active.cursorY).toBe(bare.buffer.active.cursorY)

        // Confirm the handlers actually fired on real Claude output
        const stats = mirror.eraseStats('e6')!
        expect(stats.cuuCount).toBeGreaterThan(0)
        expect(stats.cuuMax).toBeGreaterThan(0)
        expect(stats.cudMax).toBeGreaterThan(0)
        expect(stats.el[0] + stats.el[1] + stats.el[2]).toBeGreaterThan(0)

        bare.dispose()
        mirror.disposeAll()
    })
})
