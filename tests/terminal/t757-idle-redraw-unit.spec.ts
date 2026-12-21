import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'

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
        events, getSize: () => size, hasTerminal: () => true,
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
