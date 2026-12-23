import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { MIN_QUIET_MS, TerminalMirror } from '../../src/main/TerminalMirror'
import type { TerminalSession } from '../../src/shared/types'

const size = { cols: 103, rows: 41 }
const quietMs = 1500
const realNow = Date.now
let now: number
let harness: ReturnType<typeof setup>

test.beforeEach(() => {
    now = realNow()
    Date.now = () => now
    harness = setup()
})
test.afterEach(() => {
    Date.now = realNow
    harness.mirror.disposeAll()
})

// v5/samples.jsonl, rows 31–41 of sample 23. Local paths and the session title are masked.
const idle = [
    '▸ Worked for 27s • 4:22 PM',
    '',
    '• 측정 항목 5개를 보고 파일에 목록으로 옮겼습니다. 대기하겠습니다.',
    '',
    '  끝 — 완료 · 보고 ~/work/report.md',
    '',
    '',
    '› Ask Codex to do anything',
    '',
    '  GPT-6.3-Astra high · ~/work',
    '  ← for agents · ? for shortcuts                                              ⚠ 1 warning · f2 to view'
]
const redraw = '\x1b[2J\x1b[31;1H' + idle.join('\r\n')

function setup() {
    const events = new EventEmitter()
    const writes: string[] = []
    const terminals = {
        events, getSize: () => size, hasTerminal: () => true, hasChildProcess: async () => true,
        writeInput: (_id: string, data: string) => { writes.push(data) }
    }
    const mirror = new TerminalMirror(terminals as never)
    const sessions = ['s', 'other', 'partial'].map(id => ({
        id, name: id, cliToolName: 'codex', aiControl: { since: now, client: 'test' }
    }))
    const running = new Set<string>()
    const api = new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions }] },
        terminals, mirror,
        hookStatus: (id: string) => running.has(id) ? { status: 'running', source: 'hook', at: now } : null
    } as unknown as ControlApiDeps)
    for (const id of ['s', 'other']) events.emit('created', id, size.cols, size.rows)
    mirror.attach('partial')
    const output = async (data: string, id = 's') => {
        events.emit('output', id, data)
        await mirror.flush(id)
    }
    return { api, mirror, output, events, writes, running }
}

test('T757 three identical Codex repaints and control-only output leave a settled screen idle', async () => {
    const { mirror, api, output } = harness
    await output(redraw)
    const changedAt = now
    const original = mirror.screen('s')
    expect(original.slice(-idle.length)).toEqual(idle)
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
    for (const data of [redraw, redraw, redraw, '\x1b[?25l\x1b[32m\x1b]2;title\x07']) {
        now += 60505
        await output(data)
        expect(mirror.lastOutputAt('s')).toBe(now)
        expect(mirror.lastScreenChangeAt('s')).toBe(changedAt)
        const result = await api.readOutput('s', { lines: size.rows })
        expect(result.lines).toEqual(original)
        expect(result.session.state).toBe('idle')
        expect(api.listSessions().find(s => s.id === 's')?.state).toBe('idle')
    }
})

test('T757 a change above the footer is busy immediately and a repaint does not extend it', async () => {
    const { api, output } = harness
    await output(redraw)
    now += quietMs
    await output('\x1b[1;1Hone line')
    expect(api.getSession('s').state).toBe('busy')
    now += quietMs - 1
    await output('\x1b[1;1Hone line')
    expect(api.getSession('s').state).toBe('busy')
    now++
    expect(api.getSession('s').state).toBe('idle')
})

test('T757 same-ID follow-up counts even if a short job restores the original text before polling', async () => {
    const { mirror, api, output, writes, events } = harness
    await output(redraw)
    await output(redraw, 'other')
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
    await api.sendInput('s', { text: 'check again' })
    expect(writes).toEqual(['check again', '\r'])
    events.emit('output', 's', '\x1b[1;1Hchecking')
    events.emit('output', 's', redraw)
    await mirror.flush('s')
    expect(mirror.screen('s')).toEqual(mirror.screen('other'))
    expect(api.getSession('s').state).toBe('busy')
    expect(api.getSession('other').state).toBe('idle')
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
})

test('T757 pending parses and late attachment use raw output until the screen is reliable', async () => {
    const { mirror, api, output, events } = harness
    await output(redraw)
    await output(redraw, 'partial')
    now += quietMs
    events.emit('output', 's', redraw)
    expect(api.getSession('s').state).toBe('busy')
    await mirror.flush('s')
    expect(api.getSession('s').state).toBe('idle')
    await output(redraw, 'partial')
    expect(api.getSession('partial')).toMatchObject({ screenPartial: true, state: 'busy' })
    now += quietMs
    expect(api.getSession('partial').state).toBe('idle')
})

test('T757 a running hook, progress row and question remain independent of recent text changes', async () => {
    const { api, output, running } = harness
    await output(redraw)
    now += quietMs
    running.add('s')
    expect(api.getSession('s').state).toBe('busy')
    running.clear()
    await output('\x1b[36;1H◦ Working (24s • esc to interrupt)')
    now += quietMs
    expect(api.getSession('s').state).toBe('busy')
    await output('\x1b[2J\x1b[HWould you like to run the following command?\r\n› 1. Yes, proceed\r\n  2. No')
    expect(api.getSession('s').awaitingInput).toBe(true)
})

test('T757 restoring, resizing or clearing a screen does not turn the next invisible output into work', async () => {
    const { mirror, api, output, events } = harness
    const expectIdle = async () => {
        await output('\x1b[?25h')
        expect(api.getSession('s').state).toBe('idle')
    }
    await mirror.adopt('s', size, redraw)
    await expectIdle()
    events.emit('resized', 's', size.cols, 20)
    await expectIdle()
    mirror.clear('s')
    await expectIdle()
})

const SAME_LINE = 'still building\r\n'
const PRINT_EVERY_MS = 600

test('T757 a shell printing the same line stays busy after the screen text stops changing, until it stops', async () => {
    const { mirror, api, output } = harness
    await output(SAME_LINE.repeat(size.rows))
    const settled = mirror.screen('s')
    const beyondFullScrollback = 2100
    for (const lines of [1, 1, 1, 1, 1, beyondFullScrollback, 1, 1, 1, 1]) {
        now += PRINT_EVERY_MS
        await output(SAME_LINE.repeat(lines))
        expect(mirror.screen('s')).toEqual(settled)
        now += PRINT_EVERY_MS - 1
        expect(api.getSession('s').state).toBe('busy')
    }
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
})

test('T757 /wait does not return while a shell keeps printing the same line, and returns once it stops', async () => {
    const { api, output } = harness
    const clock = setInterval(() => { now = realNow() }, 5)
    await output(SAME_LINE.repeat(size.rows))
    const printer = setInterval(() => { void output(SAME_LINE) }, 100)
    try {
        expect((await api.waitForIdle('s', { quietMs: 400, timeoutMs: 1500 })).timedOut).toBe(true)
        clearInterval(printer)
        expect((await api.waitForIdle('s', { quietMs: 400, timeoutMs: 5000 })).timedOut).toBe(false)
    } finally {
        clearInterval(printer)
        clearInterval(clock)
    }
})

test('T757 a full repaint longer than the screen and an alternate screen round trip stay idle', async () => {
    const { mirror, api, output } = harness
    const transcript = '\x1b[2J\x1b[3J\x1b[H' + Array.from({ length: size.rows * 3 }, (_, row) => `row ${row}`).join('\r\n')
    await output(transcript)
    const original = mirror.screen('s')
    now += quietMs
    for (const data of [transcript, transcript, '\x1b[?1049h\x1b[?1049l']) {
        await output(data)
        expect(mirror.screen('s')).toEqual(original)
        expect(api.getSession('s').state).toBe('idle')
        now += quietMs
    }
})

test('T757 a shell repeating a line coloured by grep, which erases to the end of the row, stays busy', async () => {
    const { mirror, api, output } = harness
    const coloured = '\x1b[01;31m\x1b[Kstill\x1b[m\x1b[K building\r\n'
    await output(coloured.repeat(size.rows))
    const settled = mirror.screen('s')
    for (let i = 0; i < 6; i++) {
        now += PRINT_EVERY_MS
        await output(coloured)
        expect(mirror.screen('s')).toEqual(settled)
        expect(api.getSession('s').state).toBe('busy')
        now += PRINT_EVERY_MS - 1
        expect(api.getSession('s').state).toBe('busy')
    }
})

const panel = Array.from({ length: size.rows }, (_, row) => `panel ${String(row + 1).padStart(2, '0')}\r\n`).join('')
const cursorUp = `\x1b[${size.rows - 1}A\r`
const scrollingRepaints: { name: string, before: string, frame: string, thenBody?: string }[] = [
    { name: 'inside the alternate screen', before: '\x1b[?1049h', frame: '\x1b[H' + panel },
    { name: 'over a full scrollback', before: 'old line\r\n'.repeat(2100), frame: '\x1b[H' + panel },
    { name: 'after erasing from home', before: '', frame: '\x1b[H\x1b[J' + panel },
    { name: 'after moving the cursor up', before: panel, frame: cursorUp + panel },
    { name: 'when the cursor move arrives before the rows', before: panel, frame: cursorUp, thenBody: panel },
    { name: 'after restoring a saved cursor', before: '\x1b7', frame: '\x1b8' + panel },
    { name: 'after reverse index', before: panel, frame: '\x1bM'.repeat(size.rows - 1) + panel },
    { name: 'after clearing the screen without going home', before: '', frame: '\x1b[2J\rReady' },
    { name: 'after clearing the screen and moving to column 1', before: '', frame: '\x1b[2J\x1b[1GReady' },
    { name: 'after a selective clear of the screen', before: '', frame: '\x1b[?2J\rReady' },
    { name: 'after clearing the screen over a full scrollback', before: 'old line\r\n'.repeat(2100), frame: '\x1b[2J\rReady' },
    { name: 'when the clear sequence is split between chunks', before: 'old line\r\n'.repeat(2100), frame: '\x1b[2', thenBody: 'J\rReady' }
]
const CHUNK_GAP_MS = 80
for (const { name, before, frame, thenBody } of scrollingRepaints) {
    test(`T757 a repaint whose last line break scrolls stays idle and lets /wait return: ${name}`, async () => {
        const { mirror, api, output } = harness
        const repaint = async (pause: () => unknown): Promise<void> => {
            await output(frame)
            if (thenBody === undefined) return
            await pause()
            await output(thenBody)
        }
        const passChunkGap = (): void => { now += CHUNK_GAP_MS }
        await output(before)
        await repaint(passChunkGap)
        const original = mirror.screen('s')
        now += quietMs
        for (let i = 0; i < 6; i++) {
            await repaint(passChunkGap)
            expect(mirror.screen('s')).toEqual(original)
            expect(api.getSession('s').state).toBe('idle')
            now += PRINT_EVERY_MS
        }
        const ahead = now - realNow()
        const clock = setInterval(() => { now = realNow() + ahead }, 5)
        const painter = setInterval(() => { void repaint(() => new Promise(resolve => setTimeout(resolve, CHUNK_GAP_MS / 2))) }, 100)
        try {
            expect((await api.waitForIdle('s', { quietMs: 400, timeoutMs: 1500 })).timedOut).toBe(false)
        } finally {
            clearInterval(painter)
            clearInterval(clock)
        }
    })
}

test('T757 a progress bar one column wider than the screen pushes a row into the scrollback each time, so it stays busy', async () => {
    const { mirror, api, output } = harness
    const bar = '\r\x1b[K' + '#'.repeat(size.cols + 1)
    await output(bar.repeat(size.rows * 2))
    const settled = mirror.screen('s')
    for (let i = 0; i < 6; i++) {
        now += PRINT_EVERY_MS
        await output(bar)
        expect(mirror.screen('s')).toEqual(settled)
        now += PRINT_EVERY_MS - 1
        expect(api.getSession('s').state).toBe('busy')
    }
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
})

for (const clear of ['\x1b[H\x1b[2J', '\x1b[2J\r']) test(`T757 a shell that fills a screen cleared by ${JSON.stringify(clear)} with one line and goes on printing it never reads idle in between`, async () => {
    const { mirror, api, output } = harness
    await output(clear + SAME_LINE.repeat(size.rows))
    const settled = mirror.screen('s')
    const pollMs = 20
    for (let i = 0; i < 6; i++) {
        for (let waited = 0; waited < PRINT_EVERY_MS; waited += pollMs) {
            expect(api.getSession('s').state).toBe('busy')
            now += pollMs
        }
        await output(SAME_LINE)
        expect(mirror.screen('s')).toEqual(settled)
    }
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
})

test('T757 a shell that clears the screen once and adds a new line every 600ms stays busy past the bottom row', async () => {
    const { api, output } = harness
    await output('\x1b[2J\r')
    for (let line = 0; line < size.rows + 5; line++) {
        await output(`step ${line}\r\n`)
        expect(api.getSession('s').state).toBe('busy')
        now += PRINT_EVERY_MS
        expect(api.getSession('s').state).toBe('busy')
    }
    now += quietMs
    expect(api.getSession('s').state).toBe('idle')
})

const QUIET_TIMES = [MIN_QUIET_MS, 500, quietMs]
const stateAt = (quiet: number): string => harness.api['stateOf']({ id: 's' } as TerminalSession, quiet)

for (const every of [50, 99, 100, 150, 199]) {
    test(`T757 a shell printing one line at a steady ${every}ms after a single clear never reads idle at any quiet time, and does once it stops`, async () => {
        const { mirror, output } = harness
        await output('before')
        now += quietMs
        await output('\x1b[H\x1b[2J' + SAME_LINE.repeat(size.rows))
        const settled = mirror.screen('s')
        for (let printed = 0; printed < 12; printed++) {
            for (let waited = 0; waited < every; waited++) {
                for (const quiet of QUIET_TIMES) expect(stateAt(quiet), `quietMs ${quiet}, ${waited}ms after line ${printed}`).toBe('busy')
                now++
            }
            await output(SAME_LINE)
            expect(mirror.screen('s')).toEqual(settled)
        }
        now += quietMs
        for (const quiet of QUIET_TIMES) expect(stateAt(quiet)).toBe('idle')
    })
}

test('T757 a repaint of the same screen stays idle when the pty hands it over in four chunks of one millisecond', async () => {
    const { mirror, output } = harness
    const home = '\x1b[1H'
    const body = 'OK\r\n'.repeat(768)
    const frame = home + body
    const chunks = [frame.slice(0, 1024), frame.slice(1024, 2048), frame.slice(2048, 3072), frame.slice(3072)]
    await output(frame)
    const settled = mirror.screen('s')
    now += quietMs
    for (const chunk of chunks) {
        await output(chunk)
        expect(mirror.screen('s')).toEqual(settled)
        for (const quiet of QUIET_TIMES) expect(stateAt(quiet)).toBe('idle')
    }
})

for (const quiet of QUIET_TIMES) {
    test(`T757 /wait at quietMs ${quiet} returns while a panel taller than the screen is repainted in three chunks every 50ms`, async () => {
        const { mirror, api, output, events } = harness
        const rows = 16
        const block = Array.from({ length: rows }, (_, row) => `panel ${String(row).padStart(2, '0')} ready\r\n`).join('')
        events.emit('resized', 's', size.cols, rows)
        await output('\x1b[H' + block.repeat(3))
        const settled = mirror.screen('s')
        now += quietMs
        const ahead = now - realNow()
        const clock = setInterval(() => { now = realNow() + ahead }, 5)
        const painter = setInterval(() => { for (const chunk of ['\x1b[H' + block, block, block]) events.emit('output', 's', chunk) }, 50)
        try {
            expect((await api.waitForIdle('s', { quietMs: quiet, timeoutMs: quiet + 1000 })).timedOut).toBe(false)
            expect(mirror.screen('s')).toEqual(settled)
        } finally {
            clearInterval(painter)
            clearInterval(clock)
        }
    })
}
