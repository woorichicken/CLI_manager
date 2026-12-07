import { readFileSync } from 'fs'
import { gunzipSync } from 'zlib'
import { Terminal } from '@xterm/headless'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'

/**
 * Counting numbered marker lines in a terminal (term-loss-1205, T366 · T367).
 *
 * Claude is asked for `MARK-001 … END-001` through `MARK-200 … END-200` in one answer, with no tools.
 * Every number must be there exactly once and whole. Counted on logical lines (rows the terminal
 * wrapped are joined back), so a narrow terminal that splits `MARK-0|37` does not look like a loss.
 *
 *   missing   — no MARK-n anywhere
 *   broken    — MARK-n is there but never followed by its END-n (the line was cut and no whole copy is left)
 *   dup       — MARK-n more than once (a narrower or wider copy left in the scrollback is the usual cause)
 *   fragments — cut-off pieces anywhere, including inside a stale copy
 *
 * `MARK-001~200` is a summary row Claude sometimes adds after the answer, not a marker.
 */

export interface MarkerVerdict {
    missing: number[]
    broken: number[]
    dup: number[]
    fragments: number
}

export function markerVerdict(text: string, total: number): MarkerVerdict {
    const marks = new Map<number, number>()
    const whole = new Map<number, number>()
    let fragments = 0
    const hits = [...text.matchAll(/(MARK|END)-(\d{3})(?!~)/g)].map((match) => ({ kind: match[1], n: Number(match[2]) }))
    hits.forEach((hit, index) => {
        if (hit.kind === 'MARK') {
            marks.set(hit.n, (marks.get(hit.n) ?? 0) + 1)
            const next = hits[index + 1]
            if (next && next.kind === 'END' && next.n === hit.n) whole.set(hit.n, (whole.get(hit.n) ?? 0) + 1)
            else fragments++
        } else {
            const previous = hits[index - 1]
            if (!previous || previous.kind !== 'MARK' || previous.n !== hit.n) fragments++
        }
    })
    const verdict: MarkerVerdict = { missing: [], broken: [], dup: [], fragments }
    for (let n = 1; n <= total; n++) {
        const count = marks.get(n) ?? 0
        if (count === 0) verdict.missing.push(n)
        else if (!whole.get(n)) verdict.broken.push(n)
        if (count > 1) verdict.dup.push(n)
    }
    return verdict
}

/** The buffer as logical lines: a row xterm wrapped is joined to the row before it. */
export function logicalText(term: Terminal): string {
    const buffer = term.buffer.active
    const lines: string[] = []
    for (let index = 0; index < buffer.length; index++) {
        const line = buffer.getLine(index)!
        const nextWrapped = buffer.getLine(index + 1)?.isWrapped ?? false
        const text = line.translateToString(!nextWrapped)
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text
        else lines.push(text)
    }
    return lines.join('\n')
}

export type RecordingEvent =
    | { t: number; d: string }
    | { t: number; event: 'resize'; cols: number; rows: number }

export interface Recording {
    cols: number
    rows: number
    events: RecordingEvent[]
}

/**
 * Reads a recording: record-claude.cjs / pty-tap.cjs output (`{ t, b }` base64 chunks) or a
 * make-fixtures.cjs fixture (`{ t, d }`), plain or gzipped. Other events (marks) are dropped.
 */
export function loadRecording(file: string): Recording {
    const raw = readFileSync(file)
    const text = file.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')
    const [meta, ...records] = text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    const events: RecordingEvent[] = []
    for (const record of records) {
        if (typeof record.b === 'string') events.push({ t: record.t, d: Buffer.from(record.b, 'base64').toString('utf8') })
        else if (typeof record.d === 'string') events.push({ t: record.t, d: record.d })
        else if (record.event === 'resize') events.push({ t: record.t, event: 'resize', cols: record.cols, rows: record.rows })
    }
    return { cols: meta.cols, rows: meta.rows, events }
}

/**
 * anchored — resizeKeepingBottom where the pty got the resize (what the mirror in main does, and the
 *            renderer's xterm: both call it)
 * plain    — xterm's own resize (the code before 11-05) — the control that must still lose lines on height changes
 * none     — no resize at all. NOT a clean reference: the bytes after a resize were drawn for the new size
 */
export type ReplayMode = 'anchored' | 'plain' | 'none'

/** `earlyMs`: apply each resize that many ms before it reached the pty — the renderer resizes its xterm, then asks main. */
export async function replayRecording(recording: Recording, mode: ReplayMode, earlyMs = 0, scrollback = 10_000): Promise<string> {
    const term = new Terminal({ cols: recording.cols, rows: recording.rows, scrollback, scrollOnEraseInDisplay: true, allowProposedApi: true })
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve))
    const resize = (cols: number, rows: number) => {
        if (mode === 'anchored') resizeKeepingBottom(term, cols, rows)
        if (mode === 'plain') term.resize(cols, rows)
    }
    // In file order the resize sits exactly between the chunks the pty sent before and after it.
    // Moved earlier, it goes before every chunk that arrived less than `earlyMs` before it.
    const ordered = earlyMs === 0 ? recording.events : [...recording.events]
        .map((event, index) => ({ event, index, at: 'event' in event ? event.t - earlyMs : event.t }))
        .sort((a, b) => a.at - b.at || ('event' in b.event ? 1 : 0) - ('event' in a.event ? 1 : 0) || a.index - b.index)
        .map(({ event }) => event)
    try {
        for (const event of ordered) {
            if ('d' in event) await write(event.d)
            else resize(event.cols, event.rows)
        }
        return logicalText(term)
    } finally {
        term.dispose()
    }
}

/** Resizes between the first output holding MARK-001 and the first holding END-200: the ones that hit the streaming answer. */
export function resizesWhileStreaming(recording: Recording): number {
    const output = recording.events.filter((event): event is Extract<RecordingEvent, { d: string }> => 'd' in event)
    const start = output.find((chunk) => chunk.d.includes('MARK-001'))?.t
    const end = output.find((chunk) => chunk.d.includes('END-200'))?.t
    if (start === undefined || end === undefined) return 0
    return recording.events.filter((event) => 'event' in event && event.t >= start && event.t <= end).length
}
