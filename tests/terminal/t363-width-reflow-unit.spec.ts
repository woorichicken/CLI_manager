import { test, expect } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Terminal } from '@xterm/headless'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'

const ESC = '\x1b'
const FIXTURES = join(__dirname, 'fixtures', 'resize-recordings')
const MODES = ['anchored', 'plain', 'none'] as const
type Mode = typeof MODES[number]
type Output = { t: number; d: string }
type Resize = { t: number; event: 'resize'; cols: number; rows: number; injected?: boolean }
type RecordEvent = Output | Resize
interface Recording { cols: number; rows: number; events: RecordEvent[] }
interface Snapshot { checkpoint: string; size: string; lines: string[]; selected: string[] }
interface Difference {
    missing: number
    missingLines: string[]
    duplicate: number
    duplicateLines: { line: string; count: number }[]
    occurrenceDeficit: number
    extraCopiesVsControl: number
}
interface Metric extends Difference {
    scenario: string
    mode: Mode
    checkpoint: string
    size: string
    controlSize: string
    selected: number
    interpretation: 'comparable' | 'counterfactual' | 'invalid-control' | 'synthetic-mechanism'
    controlSelected: number
}
const metrics: Metric[] = []
const evidence: unknown[] = []

function terminal(cols: number, rows: number): Terminal {
    return new Terminal({ cols, rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
}
function write(term: Terminal, data: string): Promise<void> {
    return new Promise(resolve => term.write(data, resolve))
}
function resize(term: Terminal, mode: Mode, cols: number, rows: number): void {
    if (mode === 'anchored') resizeKeepingBottom(term, cols, rows)
    if (mode === 'plain') term.resize(cols, rows)
}
function logicalLines(term: Terminal): string[] {
    const lines: string[] = []
    for (let index = 0; index < term.buffer.active.length; index++) {
        const line = term.buffer.active.getLine(index)!
        const nextWrapped = term.buffer.active.getLine(index + 1)?.isWrapped
        let end = line.length
        while (end > 0 && line.getCell(end - 1)?.getChars() === '') end--
        const text = nextWrapped ? line.translateToString(false, 0, end) : line.translateToString(true)
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text
        else lines.push(text)
    }
    return lines.map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
}
function selectedLines(lines: string[]): string[] {
    return lines.filter(line => /Claude Code v\d|^❯ 도구는 쓰지 말고|^⏺ 추천:|^│|^비용:|^남은 할 일:/.test(line))
        .map(line => line.replace(/│/g, ' ').replace(/\s+/g, ' ').trim())
}
function frequencies(lines: string[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1)
    return counts
}
function difference(control: string[], actual: string[]): Difference {
    const reference = frequencies(control)
    const found = frequencies(actual)
    const missingLines = [...reference.keys()].filter(line => !found.has(line))
    const duplicateLines = [...found].filter(([, count]) => count > 1).map(([line, count]) => ({ line, count }))
    return {
        missing: missingLines.length, missingLines,
        duplicate: duplicateLines.reduce((sum, item) => sum + item.count - 1, 0), duplicateLines,
        occurrenceDeficit: [...reference].reduce((sum, [line, count]) => sum + Math.max(0, count - (found.get(line) ?? 0)), 0),
        extraCopiesVsControl: [...found].reduce((sum, [line, count]) => sum + Math.max(0, count - Math.max(1, reference.get(line) ?? 0)), 0)
    }
}
function load(name: string): Recording {
    const [meta, ...events] = readFileSync(join(FIXTURES, `${name}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(meta.meta).toBe(true)
    return { cols: meta.cols, rows: meta.rows, events }
}
function snapshot(term: Terminal, checkpoint: string): Snapshot {
    const lines = logicalLines(term)
    return { checkpoint, size: `${term.cols}x${term.rows}`, lines, selected: selectedLines(lines) }
}
async function replay(recording: Recording, mode: Mode): Promise<Snapshot[]> {
    const term = terminal(recording.cols, recording.rows)
    const states: Snapshot[] = []
    let checkpoint = 'before-resize'
    try {
        for (const event of recording.events) {
            if ('d' in event) await write(term, event.d)
            else {
                states.push(snapshot(term, checkpoint))
                resize(term, mode, event.cols, event.rows)
                checkpoint = `${event.injected ? 'injected' : 'recorded'}-${event.cols}x${event.rows}`
            }
        }
        states.push(snapshot(term, checkpoint))
        return states
    } finally { term.dispose() }
}
function withStreamingResizes(recording: Recording): Recording {
    let inserted = false
    const events = recording.events.flatMap((event): RecordEvent[] => {
        if (inserted || !('d' in event) || !event.d.includes('⏺')) return [event]
        const start = event.d.indexOf('⏺')
        const boundaries = [...event.d.matchAll(/\x1b\[\?25h/g)].map(match => match.index! + match[0].length).filter(index => index > start)
        expect(boundaries.length).toBeGreaterThan(3)
        const first = boundaries[Math.floor(boundaries.length / 3)]
        const second = boundaries[Math.floor(boundaries.length * 2 / 3)]
        inserted = true
        return [
            { t: event.t, d: event.d.slice(0, first) },
            { t: event.t, event: 'resize', cols: 118, rows: 50, injected: true },
            { t: event.t, d: event.d.slice(first, second) },
            { t: event.t, event: 'resize', cols: 90, rows: 36, injected: true },
            { t: event.t, d: event.d.slice(second) }
        ]
    })
    expect(inserted).toBe(true)
    expect(events.filter((event): event is Output => 'd' in event).map(event => event.d).join(''))
        .toBe(recording.events.filter((event): event is Output => 'd' in event).map(event => event.d).join(''))
    return { ...recording, events }
}
function recordMetric(scenario: string, mode: Mode, control: Snapshot, actual: Snapshot): Metric {
    const metric = {
        scenario, mode, checkpoint: actual.checkpoint, size: actual.size, controlSize: control.size,
        selected: actual.selected.length, controlSelected: control.selected.length,
        interpretation: (scenario.startsWith('synthetic-') ? 'synthetic-mechanism' : scenario.endsWith('-injected') ? 'counterfactual' : scenario === 'e4-hidden-start' ? 'invalid-control' : 'comparable') as Metric['interpretation'],
        ...difference(control.selected, actual.selected)
    }
    metrics.push(metric)
    test.info().annotations.push({ type: 'line-comparison', description: JSON.stringify(metric) })
    return metric
}

test.afterAll(() => {
    const directory = join(__dirname, 'results', process.env.METRICS_LABEL ?? 'current')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 't363.json'), JSON.stringify({
        schema: 1, generatedAt: new Date().toISOString(),
        definition: 'missing = unique control contents absent; duplicate = extra occurrences within actual; occurrenceDeficit includes removed control duplicates',
        limitation: 'No-resize is a counterfactual, not a clean transcript. TUI hard wraps and repaint corruption can change line contents. Injected resizes have no matching SIGWINCH repaint.',
        metrics, evidence
    }, null, 2) + '\n')
})

test('T363 comparator joins soft wraps and detects a removed line and an extra copy', async () => {
    const term = terminal(80, 20)
    const long = 'word '.repeat(30).trim()
    try {
        await write(term, `retained\r\n${long}\r\nremoved\r\nretained`)
        const original = logicalLines(term)
        expect(original).toEqual(['retained', long, 'removed', 'retained'])
        term.resize(120, 20)
        expect(logicalLines(term)).toEqual(original)
        const delta = difference(['retained', long, 'removed'], original.filter(line => line !== 'removed'))
        expect(delta.missingLines).toEqual(['removed'])
        expect(delta.duplicateLines).toEqual([{ line: 'retained', count: 2 }])
    } finally { term.dispose() }
})

for (const fixture of ['e1-idle-resize', 'e6-rows', 'e4-hidden-start']) {
    for (const injected of [false, true]) {
        test(`T363 ${fixture} ${injected ? 'injected width+height' : 'recorded resize'} comparison`, async () => {
            const source = load(fixture)
            const recording = injected ? withStreamingResizes(source) : source
            const scenario = `${fixture}${injected ? '-injected' : ''}`
            const states = {} as Record<Mode, Snapshot[]>
            const comparisons: Metric[] = []
            for (const mode of MODES) states[mode] = await replay(recording, mode)
            expect(states.none[0].selected.length).toBeGreaterThan(0)
            for (const mode of MODES) {
                expect(states[mode]).toHaveLength(states.none.length)
                for (let index = 0; index < states.none.length; index++) {
                    comparisons.push(recordMetric(scenario, mode, states.none[index], states[mode][index]))
                }
            }
            evidence.push({ scenario, states })
            if (fixture === 'e1-idle-resize' && !injected) {
                expect(states.anchored).toEqual(states.plain)
                expect(comparisons.every(metric => metric.missing === 0)).toBe(true)
                expect(comparisons.filter(metric => metric.checkpoint === 'recorded-111x43').map(metric => metric.duplicate)).toEqual([6, 6, 0])
            }
            if (fixture === 'e6-rows' && !injected) {
                expect(comparisons.filter(metric => metric.mode === 'anchored').every(metric => metric.missing === 0 && metric.duplicate === 0)).toBe(true)
                for (const state of states.anchored) expect(state.selected.filter(line => line.startsWith('⏺ 추천:'))).toHaveLength(1)
                expect(states.plain[1].selected.filter(line => line.startsWith('⏺ 추천:'))).toHaveLength(0)
                expect(states.none[1].selected.filter(line => line.startsWith('⏺ 추천:'))).toHaveLength(0)
            }
            if (fixture === 'e4-hidden-start') test.info().annotations.push({
                type: 'invalid-control', description: 'The 80-column no-resize replay receives 111-column cursor-addressed repaint bytes. Exact line differences cannot establish content loss.'
            })
            if (injected) test.info().annotations.push({
                type: 'counterfactual', description: 'Injected at cursor-show boundaries inside recorded answer streaming, without generating a matching SIGWINCH repaint. Raw mismatch is not a live-agent reproduction.'
            })
        })
    }
}

const CONFIRMED = ['CONFIRMED-001', 'CONFIRMED-002', 'CONFIRMED-003']
for (const dimensions of [[80, 6, 120, 6], [120, 5, 80, 5], [80, 6, 120, 8], [120, 5, 80, 7]]) {
    test(`T363 synthetic old-frame erase ${dimensions.join('-')}`, async () => {
        const [cols, rows, newCols, newRows] = dimensions
        const frame = ['x'.repeat(100), '─'.repeat(40), '❯ ', '─'.repeat(40), 'footer']
        const frameRows = frame.reduce((sum, line) => sum + Math.ceil(line.length / cols), 0)
        const states: { mode: Mode; before: string[]; afterResize: string[]; afterErase: string[] }[] = []
        for (const mode of MODES) {
            const term = terminal(cols, rows)
            try {
                await write(term, [...CONFIRMED, ...frame].join('\r\n') + `${ESC}[2A\r${ESC}[2C`)
                const before = logicalLines(term)
                expect(CONFIRMED.every(line => before.includes(line))).toBe(true)
                expect(term.buffer.active.baseY).toBeGreaterThanOrEqual(CONFIRMED.length)
                expect(term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY)?.translateToString(true).trim()).toBe('❯')
                resize(term, mode, newCols, newRows)
                const afterResize = logicalLines(term)
                await write(term, `${ESC}[2B` + `${ESC}[2K${ESC}[1A`.repeat(frameRows - 1) + `${ESC}[J`)
                states.push({ mode, before, afterResize, afterErase: logicalLines(term) })
            } finally { term.dispose() }
        }
        const scenario = `synthetic-${dimensions.join('-')}`
        const control = states.find(state => state.mode === 'none')!
        expect(CONFIRMED.filter(line => control.afterErase.includes(line))).toEqual(CONFIRMED)
        for (const state of states) recordMetric(scenario, state.mode,
            { checkpoint: 'old-frame-erase', size: `${cols}x${rows}`, lines: control.afterErase, selected: CONFIRMED },
            { checkpoint: 'old-frame-erase', size: state.mode === 'none' ? `${cols}x${rows}` : `${newCols}x${newRows}`,
                lines: state.afterErase, selected: state.afterErase.filter(line => CONFIRMED.includes(line)) })
        evidence.push({ scenario, frameRows, eraseUpCount: frameRows - 1, states })
        for (const state of states) expect(CONFIRMED.filter(line => state.afterResize.includes(line))).toEqual(CONFIRMED)
        test.info().annotations.push({ type: 'synthetic-mechanism', description: 'Cursor is in the input box during resize; then moves two rows to the footer. Erase uses the old frame row count minus one upward steps, including the first row with ED0. This prescribed erase is not recorded Claude behavior.' })
        test.fail(newCols > cols, 'Prescribed stale-frame erase deletes CONFIRMED-003 after widening; mechanism only, not a recorded C1 reproduction')
        expect(states.map(state => ({ mode: state.mode, retained: CONFIRMED.filter(line => state.afterErase.includes(line)) })))
            .toEqual(MODES.map(mode => ({ mode, retained: CONFIRMED })))
    })
}


test('T363 known height control: plain e6 should retain its settled answer marker at 36 rows', async () => {
    const states = await replay(load('e6-rows'), 'plain')
    expect(states[0].selected.filter(line => line.startsWith('⏺ 추천:'))).toHaveLength(1)
    test.fail(true, 'Known T86 height loss; no-resize also loses this marker, so the c-relative metric alone misses it')
    expect(states[1].selected.filter(line => line.startsWith('⏺ 추천:'))).toHaveLength(1)
})
