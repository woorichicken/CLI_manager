#!/usr/bin/env node
// T620 probe: measures ONE xterm buffer configuration and prints one JSON line.
// Run as `node --expose-gc t620-xterm-memory.cjs '<json config>'`, one process per configuration,
// so every number starts from a fresh heap and a large configuration cannot pile on top of another.
//
// Uses @xterm/headless 6.0.0 with the options TerminalView.tsx gives the renderer's xterm (scrollback,
// scrollOnEraseInDisplay). The buffer core (BufferLine, CircularList, reflow) is the same code @xterm/xterm
// runs in the renderer; the DOM renderer, link addons and React are NOT in this process — numbers here are
// the buffer only, measured. Anything about the renderer as a whole is an estimate unless the Electron
// spec measured it.
//
// Modes:
//   single — one terminal: fill, overflow past the cap, reflow (width change), small writes, dispose
//   multi  — `count` terminals filled the same way: total memory, then dispose all
'use strict'

const path = require('path')
const { Terminal } = require(path.join(__dirname, '../../../node_modules/@xterm/headless'))

if (typeof global.gc !== 'function') {
    console.error('run with node --expose-gc')
    process.exit(2)
}

const config = JSON.parse(process.argv[2] || '{}')
const cols = config.cols ?? 100
const rows = config.rows ?? 40
const scrollback = config.scrollback ?? 10000
const lines = config.lines ?? 2000
const kind = config.kind ?? 'full'
const linesPerWrite = config.linesPerWrite ?? 100
const overflowLines = config.overflowLines ?? 0
const smallWrites = config.smallWrites ?? 0
const reflowTo = config.reflowTo ?? 0
const count = config.count ?? 1

function memory() {
    global.gc()
    global.gc()
    const m = process.memoryUsage()
    return { arrayBuffers: m.arrayBuffers, heapUsed: m.heapUsed, rss: m.rss }
}

function delta(after, before) {
    return {
        arrayBuffers: after.arrayBuffers - before.arrayBuffers,
        heapUsed: after.heapUsed - before.heapUsed,
        rss: after.rss - before.rss
    }
}

const MARKER_DIGITS = 7

function markerLine(n) {
    const head = 'L' + String(n).padStart(MARKER_DIGITS, '0') + ' '
    if (kind === 'short') return head + 'print 1234567890'
    // Exactly `cols` characters: a full row that does not wrap (the cursor waits at the edge, then CR LF).
    return (head + 'x'.repeat(Math.max(0, cols - head.length))).slice(0, cols)
}

function write(term, data) {
    return new Promise(resolve => term.write(data, resolve))
}

async function fill(term, from, total) {
    for (let n = from; n < from + total; n += linesPerWrite) {
        const end = Math.min(from + total, n + linesPerWrite)
        let chunk = ''
        for (let i = n; i < end; i++) chunk += markerLine(i + 1) + '\r\n'
        await write(term, chunk)
    }
}

function newTerminal() {
    return new Terminal({ cols, rows, scrollback, allowProposedApi: true, scrollOnEraseInDisplay: true })
}

/** Marker numbers of every buffer row that carries one, top to bottom (wrapped rows joined first). */
function markers(term) {
    const buffer = term.buffer.active
    const found = []
    let logical = ''
    for (let y = 0; y < buffer.length; y++) {
        const line = buffer.getLine(y)
        if (!line) continue
        logical = line.isWrapped ? logical + line.translateToString(true) : line.translateToString(true)
        const next = buffer.getLine(y + 1)
        if (next && next.isWrapped) continue
        const match = /^L(\d{7}) /.exec(logical)
        if (match) found.push(Number(match[1]))
    }
    return found
}

function continuity(found) {
    let gaps = 0
    for (let i = 1; i < found.length; i++) if (found[i] !== found[i - 1] + 1) gaps++
    return { count: found.length, first: found[0] ?? null, last: found[found.length - 1] ?? null, gaps }
}

/** xterm keeps a disposed terminal reachable from a pending timer for one macrotask; measured, it is gone 100ms later. */
function settle() {
    return new Promise(resolve => setTimeout(resolve, 200))
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
}

async function single() {
    const before = memory()
    let term = newTerminal()
    const created = memory()
    const fillStart = performance.now()
    await fill(term, 0, lines)
    const fillMs = performance.now() - fillStart
    const filled = memory()
    const retainedRows = term.buffer.active.length - rows
    const fillDelta = delta(filled, created)
    const result = {
        mode: 'single',
        config: { cols, rows, scrollback, lines, kind, linesPerWrite },
        measured: {
            bufferLength: term.buffer.active.length,
            fillMs,
            linesPerSecond: lines / (fillMs / 1000),
            created: delta(created, before),
            fill: fillDelta,
            bytesPerScrollbackRow: retainedRows > 0 ? {
                arrayBuffers: fillDelta.arrayBuffers / retainedRows,
                heapUsed: fillDelta.heapUsed / retainedRows
            } : null,
            markers: continuity(markers(term))
        }
    }

    if (overflowLines > 0) {
        const start = performance.now()
        await fill(term, lines, overflowLines)
        const ms = performance.now() - start
        const after = memory()
        result.measured.overflow = {
            lines: overflowLines,
            ms,
            linesPerSecond: overflowLines / (ms / 1000),
            growthAfterFill: delta(after, filled),
            bufferLength: term.buffer.active.length,
            markers: continuity(markers(term))
        }
    }

    if (smallWrites > 0) {
        // An echoed keystroke or a prompt line: tiny writes into a terminal whose buffer is already full.
        // `callbackMicros` is the time to each write's callback — mostly xterm's setTimeout before it parses, so a
        // latency floor, not work. `batchedMicrosPerWrite` queues them all and divides: the parsing work itself.
        const times = []
        for (let i = 0; i < smallWrites; i++) {
            const start = performance.now()
            await write(term, i % 10 === 9 ? '\r\n' : 'k')
            times.push((performance.now() - start) * 1000)
        }
        const batchStart = performance.now()
        let last = null
        for (let i = 0; i < smallWrites; i++) last = write(term, i % 10 === 9 ? '\r\n' : 'k')
        await last
        const batchMicros = (performance.now() - batchStart) * 1000
        result.measured.smallWrites = {
            count: smallWrites,
            callbackMicros: { median: median(times), p95: [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)] },
            batchedMicrosPerWrite: batchMicros / smallWrites
        }
    }

    if (reflowTo > 0) {
        // Showing a hidden tab after the window's width changed: xterm reflows the whole buffer at once.
        const markersBefore = continuity(markers(term))
        const narrowStart = performance.now()
        term.resize(reflowTo, rows)
        const narrowMs = performance.now() - narrowStart
        const narrowLength = term.buffer.active.length
        const narrowMarkers = continuity(markers(term))
        const backStart = performance.now()
        term.resize(cols, rows)
        const backMs = performance.now() - backStart
        result.measured.reflow = {
            from: cols,
            to: reflowTo,
            ms: narrowMs,
            markersBefore,
            bufferLengthAfter: narrowLength,
            markersAfter: narrowMarkers,
            backMs,
            bufferLengthBack: term.buffer.active.length
        }
    }

    term.dispose()
    // Dropped the way an unmounted view drops it, so the residual shows what dispose itself leaves behind.
    term = null
    await settle()
    const disposed = memory()
    result.measured.residualAfterDispose = delta(disposed, before)
    return result
}

async function filledTerminal() {
    const term = newTerminal()
    await fill(term, 0, lines)
    return term
}

async function multi() {
    const before = memory()
    const terms = []
    const start = performance.now()
    // No terminal in a local of this suspended async frame: V8 keeps such a binding alive across later awaits,
    // which read as one terminal never freed after dispose.
    for (let i = 0; i < count; i++) terms.push(await filledTerminal())
    const ms = performance.now() - start
    const filled = memory()
    const total = delta(filled, before)
    const lengths = terms.map(term => term.buffer.active.length)
    terms.forEach(term => term.dispose())
    terms.length = 0
    await settle()
    const disposed = memory()
    return {
        mode: 'multi',
        config: { count, cols, rows, scrollback, lines, kind, linesPerWrite },
        measured: {
            fillMs: ms,
            total,
            perTerminal: { arrayBuffers: total.arrayBuffers / count, heapUsed: total.heapUsed / count, rss: total.rss / count },
            bufferLengths: { min: Math.min(...lengths), max: Math.max(...lengths) },
            residualAfterDispose: delta(disposed, before)
        }
    }
}

;(config.mode === 'multi' ? multi() : single()).then(
    result => {
        result.node = process.version
        process.stdout.write(JSON.stringify(result) + '\n')
    },
    error => {
        console.error(error && error.stack || String(error))
        process.exit(1)
    }
)
