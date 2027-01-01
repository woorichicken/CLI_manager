import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const ID = 's'
const COLS = 103
const ROWS = 41
const QUIET_MS = 1_500
const REDRAW_MS = 600
const DEADLINE_MS = 5_000
const rule = '─'.repeat(COLS)
const working = ['✻ Working (6s · esc to interrupt)']
const finished = ['fixture finished', rule, '❯ ', rule]

function permission(action: string) {
    return [
        rule, ' Bash command', ' ' + action, '',
        ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No',
        ' tab to amend · esc to cancel'
    ]
}

function harness(agent: 'claude' | 'codex' = 'claude') {
    const events = new EventEmitter()
    const session = { id: ID, name: ID, cliToolName: agent, aiControl: { since: 1, client: 'test' } }
    const writes: string[] = []
    const controls = {
        behind: false,
        hookAwaitsInput: false,
        onWrite: () => {},
        onFlush: () => {}
    }
    let reads = 0
    const terminals = {
        events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true,
        awaitsNewShell: () => false,
        shellsLeft: async () => new Set<string>(),
        writeInput(_id: string, data: string) {
            writes.push(data)
            controls.onWrite()
            return true
        }
    }
    const mirror = new TerminalMirror(terminals as never)
    const flush = mirror.flush.bind(mirror)
    mirror.flush = async (id) => {
        controls.onFlush()
        return controls.behind ? false : flush(id)
    }
    events.emit('created', ID, COLS, ROWS)
    const api = new ControlApiService({
        store: { get: () => [{ id: 'w', sessions: [session] }], set: () => undefined }, broadcast: () => undefined,
        terminals, mirror,
        hookStatus: () => controls.hookAwaitsInput ? { status: 'ready', source: 'hook', awaitingInput: true } : null,
        noteSessionRead: () => { reads++ }
    } as unknown as ControlApiDeps)
    let frame = 0
    let rows: string[] = []
    const timers: NodeJS.Timeout[] = []
    const paint = () => {
        const dot = frame++ % 2 ? '○' : '●'
        events.emit('output', ID, '\x1b[2J\x1b[H' + [dot, ...rows].join('\r\n'))
    }
    const show = (next: string[]) => { rows = next; paint() }
    const schedule = (ms: number, run: () => void) => { timers.push(setTimeout(run, ms)) }
    const redraw = () => {
        const timer = setInterval(paint, REDRAW_MS)
        timers.push(timer)
        return () => clearInterval(timer)
    }
    const wait = () => api.waitForIdle(ID, { quietMs: QUIET_MS, timeoutMs: DEADLINE_MS })
    const dispose = () => {
        for (const timer of timers) clearTimeout(timer)
        mirror.disposeAll()
    }
    return { api, mirror, show, schedule, redraw, wait, dispose, controls, writes, reads: () => reads }
}

test('T2152 a permission question returns even while its screen changes', async () => {
    const h = harness()
    try {
        h.show(permission('first fixture action'))
        h.redraw()
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { state: 'busy', awaitingInput: true } })
        expect(result.waitedMs).toBeGreaterThanOrEqual(QUIET_MS)
        expect(result.waitedMs).toBeLessThan(DEADLINE_MS)
    } finally {
        h.dispose()
    }
})

test('T2152 a question cleared in one second leaves the wait following the work', async () => {
    const h = harness()
    try {
        h.show(permission('transient fixture action'))
        h.schedule(1_000, () => h.show(working))
        h.schedule(3_000, () => h.show(finished))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { state: 'idle', awaitingInput: false } })
        expect(result.lines).toContain('fixture finished')
        expect(result.waitedMs).toBeGreaterThanOrEqual(3_000)
    } finally {
        h.dispose()
    }
})

test('T2152 after input, the wait reports the second question when the first has cleared', async () => {
    const h = harness()
    try {
        h.show(permission('first fixture action'))
        h.redraw()
        h.controls.onWrite = () => {
            h.schedule(1_000, () => h.show(working))
            h.schedule(1_800, () => h.show(permission('second fixture action')))
        }
        const { output } = await h.api.sendInputAndWait(ID, { keys: ['enter'] }, DEADLINE_MS, new AbortController().signal)
        expect(h.writes).toEqual(['\r'])
        expect(output).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(output.lines).toContain(' second fixture action')
        expect(output.waitedMs).toBeGreaterThanOrEqual(1_800 + QUIET_MS - 50)
    } finally {
        h.dispose()
    }
})

test('T2152 an old Codex approval above active progress keeps waiting', async () => {
    const h = harness('codex')
    try {
        h.show([
            'Would you like to run the following command?',
            '• The write was denied by the sandbox.',
            '• Working (6s • esc to interrupt)', '',
            rule, '› Ask Codex to do anything', rule, '  Codex low · /tmp/fixture', '  ? for shortcuts'
        ])
        await h.mirror.flush(ID)
        expect(h.mirror.showsAwaitingInput(ID)).toBe(true)
        expect(h.api.getSession(ID)).toMatchObject({ state: 'busy', awaitingInput: false })
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: true, session: { state: 'busy', awaitingInput: false } })
    } finally {
        h.dispose()
    }
})

test('T2152 time with a screen that fell behind does not count toward a question', async () => {
    const h = harness()
    try {
        h.show(permission('fixture action'))
        h.redraw()
        h.schedule(600, () => { h.controls.behind = true })
        h.schedule(1_400, () => { h.controls.behind = false })
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(result.waitedMs).toBeGreaterThanOrEqual(1_400 + QUIET_MS - 50)
        expect(result.waitedMs).toBeLessThan(DEADLINE_MS)
    } finally {
        h.dispose()
    }
})

test('T2152 a stale hook cannot end a wait after an answer resumes work', async () => {
    for (const activity of ['Writing the reply', 'Running the next tool']) {
        const h = harness()
        try {
            h.controls.hookAwaitsInput = true
            h.show([activity, ...working])
            await h.mirror.flush(ID)
            expect(h.api.getSession(ID)).toMatchObject({ state: 'busy', awaitingInput: true })
            expect(h.mirror.showsAwaitingInput(ID, 'status')).toBe(false)
            h.schedule(2_800, () => {
                h.controls.hookAwaitsInput = false
                h.show(finished)
            })
            const result = await h.wait()
            expect(result).toMatchObject({ timedOut: false, session: { state: 'idle', awaitingInput: false } })
            expect(result.lines).toContain('fixture finished')
        } finally {
            h.dispose()
        }
    }
})

test('T2152 a numbered list still being written does not end a wait', async () => {
    const h = harness()
    try {
        const list = ['1. Yes, proceed with the review.', '2. Collect the fixtures.', '3. Record the outcome.']
        h.show([...list, ...working])
        await h.mirror.flush(ID)
        expect(h.api.getSession(ID)).toMatchObject({ state: 'busy', awaitingInput: true })
        for (let ms = 300; ms < 2_800; ms += 300) {
            h.schedule(ms, () => h.show([...list, 'Part of the reply at ' + ms, ...working]))
        }
        h.schedule(2_800, () => h.show(finished))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { state: 'idle', awaitingInput: false } })
        expect(result.lines).toContain('fixture finished')
    } finally {
        h.dispose()
    }
})

test('T2152 an earlier Claude question above current progress does not end a wait', async () => {
    const h = harness()
    try {
        h.show([...permission('earlier action'), '⌙ The fixture choice was recorded.', ...working])
        await h.mirror.flush(ID)
        expect(h.api.getSession(ID)).toMatchObject({ state: 'busy', awaitingInput: true })
        h.schedule(2_800, () => h.show(finished))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { state: 'idle', awaitingInput: false } })
        expect(result.lines).toContain('fixture finished')
    } finally {
        h.dispose()
    }
})

test('T2152 a different question starts its own quiet interval', async () => {
    const h = harness()
    try {
        h.show(permission('first fixture action'))
        h.redraw()
        h.schedule(1_200, () => h.show(permission('second fixture action')))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(result.lines).toContain(' second fixture action')
        expect(result.waitedMs).toBeGreaterThanOrEqual(1_200 + QUIET_MS - 50)
    } finally {
        h.dispose()
    }
})

test('T2152 a Codex question whose choices are only described anew starts its own quiet interval', async () => {
    const h = harness('codex')
    const question = (described: string) => [
        '  Question 1/1 (1 unanswered)', '  Which fixture goes first?', '',
        `  › 1. Left                ${described}`, '    2. Right               The other one.',
        '    3. None of the above   Optionally, add details in notes (tab)', '',
        '  tab to add notes | enter to submit answer | esc to interrupt'
    ]
    try {
        h.show(question('Keeps the files.'))
        h.redraw()
        h.schedule(1_200, () => h.show(question('Deletes the files.')))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(result.lines.join('\n')).toContain('Deletes the files.')
        expect(result.waitedMs).toBeGreaterThanOrEqual(1_200 + QUIET_MS - 50)
    } finally {
        h.dispose()
    }
})

test('T2152 a Codex question of two rows whose first row alone changes starts its own quiet interval', async () => {
    const h = harness('codex')
    const question = (first: string) => [
        '  Question 1/1 (1 unanswered)', `  ${first}`, '  Which one goes first?', '',
        '  › 1. Left                The first one.', '    2. Right               The other one.',
        '    3. None of the above   Optionally, add details in notes (tab)', '',
        '  tab to add notes | enter to submit answer | esc to interrupt'
    ]
    try {
        h.show(question('The files are kept.'))
        h.redraw()
        h.schedule(1_200, () => h.show(question('The files are deleted.')))
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(result.lines.join('\n')).toContain('The files are deleted.')
        expect(result.waitedMs).toBeGreaterThanOrEqual(1_200 + QUIET_MS - 50)
    } finally {
        h.dispose()
    }
})

for (const [name, separate] of [['in one call', false], ['in a call of its own', true]] as const) {
    test(`T2152 a question just answered does not end the wait ${name}, the next one does`, async () => {
        const h = harness()
        try {
            h.show(permission('first fixture action'))
            h.redraw()
            h.controls.onWrite = () => {
                h.schedule(2_400, () => h.show(permission('second fixture action')))
            }
            const input = { keys: ['enter'] }
            const output = separate
                ? (await h.api.sendInput(ID, input), await h.api.waitForIdle(ID, { quietMs: QUIET_MS, timeoutMs: DEADLINE_MS }))
                : (await h.api.sendInputAndWait(ID, input, DEADLINE_MS, new AbortController().signal)).output
            expect(h.writes).toEqual(['\r'])
            expect(output).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
            expect(output.lines).toContain(' second fixture action')
            expect(output.waitedMs).toBeGreaterThanOrEqual(2_400 + QUIET_MS - 50)
        } finally {
            h.dispose()
        }
    })
}

test('T2152 a question gone at the last look leaves the wait following the work', async () => {
    const h = harness()
    try {
        h.show(permission('fixture action'))
        const stopRedraw = h.redraw()
        const started = Date.now()
        let looks = 0
        h.controls.onFlush = () => {
            if (Date.now() - started < 1_550 || ++looks !== 2) return
            stopRedraw()
            h.show(working)
            h.schedule(400, () => h.show(finished))
        }
        const result = await h.wait()
        expect(result).toMatchObject({ timedOut: false, session: { state: 'idle', awaitingInput: false } })
        expect(result.lines).toContain('fixture finished')
    } finally {
        h.dispose()
    }
})

test('T2152 a clock set back while a question is open does not hold the wait', async () => {
    const h = harness()
    const now = Date.now
    try {
        h.show(permission('fixture action'))
        h.redraw()
        const started = performance.now()
        h.schedule(500, () => { Date.now = () => now() - 60_000 })
        const result = await h.api.waitForIdle(ID, { quietMs: QUIET_MS, timeoutMs: 30_000 })
        expect(result).toMatchObject({ timedOut: false, session: { awaitingInput: true } })
        expect(performance.now() - started).toBeLessThan(DEADLINE_MS)
    } finally {
        Date.now = now
        h.dispose()
    }
})

test('T2152 a release while a question is open still ends the wait with its own answer', async () => {
    const h = harness()
    try {
        h.show(permission('fixture action'))
        h.redraw()
        h.schedule(900, () => { h.api.releaseSession(ID) })
        await expect(h.wait()).rejects.toMatchObject({ code: 'disconnected' })
    } finally {
        h.dispose()
    }
})
