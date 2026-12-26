import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { gunzipSync } from 'zlib'
import { EventEmitter } from 'events'
import Module from 'module'
import ts from 'typescript'
import { Terminal as Headless } from '@xterm/headless/lib-headless/xterm-headless.js'
import { keepDrawing, type TerminalCopy } from '../../src/shared/terminalCopy'
import { DaemonPty, PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'
import { failingStep, type FailingStep } from './fixtures/failing-step'

/**
 * T1547 — a terminal whose drawing step fails goes on drawing, and says that its screen is not the program's until the
 * program has drawn a whole one. Electron-less; the failing step is a double, the rest is xterm as installed.
 */

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
/** Taken from the manager itself: a spec that ran before in this process may have loaded it with its own windows. */
const drawnAnew: string[] = []
const WINDOW = { isDestroyed: () => false, webContents: { send: () => undefined } }
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [WINDOW] } }
    return realLoad.call(this, request, parent, isMain)
}
/* eslint-disable @typescript-eslint/no-require-imports */
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
const { ControlApiService } = require('../../src/main/ControlApiService') as typeof import('../../src/main/ControlApiService')
/* eslint-enable @typescript-eslint/no-require-imports */
type TerminalMirror = InstanceType<typeof TerminalMirror>
moduleWithLoad._load = realLoad

const OPTIONS = { cols: 40, rows: 6, scrollback: 100, scrollOnEraseInDisplay: true, allowProposedApi: true }
const WHOLE = '\x1b[2J\x1b[Hone\r\ntwo'

let errors: typeof console.error
test.beforeEach(() => {
    errors = console.error
    console.error = () => undefined
})
test.afterEach(() => { console.error = errors })

const write = (term: Headless, data: string): Promise<void> => new Promise((resolve) => term.write(data, resolve))
const rows = (term: Headless): string[] => {
    const buffer = term.buffer.active
    return Array.from({ length: term.rows }, (_, row) => {
        const line = buffer.getLine(buffer.baseY + row)
        return `${line?.isWrapped ? '~' : ' '}${line?.translateToString(true, 0, term.cols)}`
    })
}
const shows = (term: Headless): string => `${rows(term).join('\n')}\n${term.buffer.active.type} ${term.buffer.active.cursorX},${term.buffer.active.cursorY}`

function watched(onLost?: () => void): { term: Headless; step: FailingStep; copy: TerminalCopy; clock: { now: number } } {
    const term = new Headless(OPTIONS)
    const step = failingStep(term)
    const clock = { now: 1_000 }
    return { term, step, copy: keepDrawing(term, onLost, () => clock.now), clock }
}
async function lost(onLost?: () => void): Promise<ReturnType<typeof watched>> {
    const made = watched(onLost)
    made.step.fail = true
    await write(made.term, 'a\r\nb\r\nc')
    return made
}

test('T1547 the xterm of the windows and the one of main are both ones it knows', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Terminal: Window } = require('@xterm/xterm/lib/xterm.js') as { Terminal: typeof Headless }
    expect(keepDrawing(new Window(OPTIONS)).watching).toBe(true)
    expect(keepDrawing(new Headless(OPTIONS)).watching).toBe(true)
})

test('T1547 an xterm it does not know is left as it is, and says so', () => {
    const warned: string[] = []
    const warn = console.warn
    console.warn = (...words) => void warned.push(words.join(' '))
    try {
        const term = new Headless(OPTIONS)
        ;(term as any)._core._writeBuffer._action = undefined
        const copy = keepDrawing(term)
        expect([copy.watching, copy.isCurrent(), copy.damage()]).toEqual([false, true, null])
        expect(warned).toHaveLength(1)
    } finally {
        console.warn = warn
    }
})

test('T1547 what comes after the failed step is drawn and answered', async () => {
    const { term, copy } = await lost()
    await write(term, '\r\nd')
    expect(rows(term).join('')).toContain('c')
    expect(rows(term).join('')).toContain('d')
    expect(copy.isCurrent()).toBe(false)
    expect(copy.damage()).toBe('text')
})

test('T1547 it is current again once a whole screen was drawn and the drawing has paused', async () => {
    const { term, copy, clock } = await lost()
    await write(term, WHOLE)
    expect(copy.isCurrent()).toBe(false)
    clock.now += 199
    expect(copy.isCurrent()).toBe(false)
    clock.now += 1
    expect(copy.isCurrent()).toBe(true)
    expect(rows(term).slice(0, 2)).toEqual([' one', ' two'])
})

test('T1547 a program that never pauses is waited for a second', async () => {
    const { term, copy, clock } = await lost()
    await write(term, WHOLE)
    for (let at = 0; at < 9; at++) {
        clock.now += 100
        await write(term, '.')
        expect(copy.isCurrent()).toBe(false)
    }
    clock.now += 100
    await write(term, '.')
    expect(copy.isCurrent()).toBe(true)
})

for (const [what, drawn] of [
    ['only what follows', '\r\nd\r\ne'],
    ['the screen erased without a place for the cursor', '\x1b[2Jone'],
    ['one row left as it was', '\x1b[H\x1b[2K\x1b[1B\x1b[2K\x1b[1B\x1b[2K\x1b[1B\x1b[2K\x1b[1B\x1b[2K'],
    ['the screen erased within margins', '\x1b[2;4r\x1b[2J\x1b[Hone']
] as const) {
    test(`T1547 it is not current after ${what}`, async () => {
        const { term, copy, clock } = await lost()
        await write(term, drawn)
        clock.now += 5_000
        expect(copy.isCurrent()).toBe(false)
    })
}

test('T1547 row by row is a whole screen too', async () => {
    const { term, copy, clock } = await lost()
    await write(term, `\x1b[H${'\x1b[2K\x1b[1B'.repeat(OPTIONS.rows)}\x1b[Hone`)
    clock.now += 5_000
    expect(copy.isCurrent()).toBe(true)
})

test('T1547 so is the screen erased, what scrolled off erased, and then the cursor put at the start', async () => {
    const { term, copy, clock } = await lost()
    await write(term, '\x1b[2J\x1b[3J\x1b[Hone')
    clock.now += 5_000
    expect(copy.isCurrent()).toBe(true)
    expect(rows(term)[0]).toBe(' one')
})

test('T1547 a tab stop cleared at a place that is not known: where the next tabs go is not known either', async () => {
    const { term, copy, clock } = await lost()
    await write(term, `\x1b[g${WHOLE}`)
    clock.now += 5_000
    expect([copy.isCurrent(), copy.damage()]).toEqual([false, 'modes'])
})

test('T1547 a row that was the end of the one above it is a row of its own once erased', async () => {
    const { term, copy, clock } = watched()
    // the second row goes on from the first, and is empty again
    await write(term, `${'x'.repeat(OPTIONS.cols)}y\x1b[2;1H\x1b[X`)
    expect(rows(term)[1]).toBe('~')
    copy.restored('text')
    await write(term, '\x1b[2J\x1b[H\r\none')
    clock.now += 5_000
    expect(copy.isCurrent()).toBe(true)
    expect(rows(term).filter((row) => row.startsWith('~'))).toEqual([])
})

for (const [what, then] of [
    ['a new size', (term: Headless) => term.resize(40, 9)],
    ['a cursor put back where it was saved', (term: Headless) => write(term, '\x1b8')],
    ['a return from the whole-screen buffer', (term: Headless) => write(term, '\x1b[?1049h\x1b[?1049l')]
] as const) {
    test(`T1547 what the failed step left out can come back with ${what}: not current then`, async () => {
        const { term, copy, clock } = await lost()
        await write(term, WHOLE)
        clock.now += 5_000
        expect(copy.isCurrent()).toBe(true)
        await then(term)
        clock.now += 5_000
        expect(copy.isCurrent()).toBe(false)
    })
}

test('T1547 a failure outside the text needs a new copy, or a full reset', async () => {
    const term = new Headless(OPTIONS)
    const step = failingStep(term, 'resetModePrivate')
    const clock = { now: 1_000 }
    const copy = keepDrawing(term, undefined, () => clock.now)
    step.fail = true
    await write(term, '\x1b[?25l')
    await write(term, WHOLE)
    clock.now += 5_000
    expect([copy.isCurrent(), copy.damage()]).toEqual([false, 'modes'])
    copy.restored(null)
    clock.now += 5_000
    expect([copy.isCurrent(), copy.damage()]).toEqual([true, null])
    step.fail = true
    await write(term, '\x1b[?25l')
    await write(term, '\x1bcone')
    clock.now += 5_000
    expect(copy.isCurrent()).toBe(true)
})

test('T1547 a callback that throws does not stop what is written after it', async () => {
    const { term, copy } = watched()
    term.write('one', () => { throw new Error('a reader that fails') })
    await write(term, '\r\ntwo')
    expect(rows(term).slice(0, 2)).toEqual([' one', ' two'])
    expect(copy.isCurrent()).toBe(true)
})

test('T1547 a size that could not be taken leaves it not current, and drawing goes on', async () => {
    const term = new Headless(OPTIONS)
    ;(term as any)._core.resize = () => { throw new Error('a size that fails') }
    const copy = keepDrawing(term)
    term.resize(50, 9)
    await write(term, 'one')
    expect(rows(term)[0]).toBe(' one')
    expect([copy.isCurrent(), copy.damage()]).toEqual([false, 'modes'])
})

test('T1547 a new copy is asked for once a minute at most, and one line is logged', async () => {
    let asked = 0
    let logged = 0
    console.error = () => { logged++ }
    const { term, step, clock } = await lost(() => { asked++ })
    for (let more = 0; more < 5; more++) {
        step.fail = true
        await write(term, '\r\n')
    }
    expect([asked, logged]).toEqual([1, 1])
    clock.now += 60_000
    step.fail = true
    await write(term, '\r\n')
    expect([asked, logged]).toEqual([2, 2])
})

const FIXTURES = path.join(__dirname, 'fixtures')
type Step = { t: number; data?: string; cols?: number; rows?: number }
function recording(file: string): { size: { cols: number; rows: number }; steps: Step[] } {
    const raw = fs.readFileSync(path.join(FIXTURES, file))
    const lines = String(file.endsWith('.gz') ? gunzipSync(raw) : raw).trim().split('\n').map((line) => JSON.parse(line))
    const [meta, ...events] = lines
    return {
        size: { cols: meta.cols, rows: meta.rows },
        steps: events.map((event) => (event.event === 'resize'
            ? { t: event.t, cols: event.cols, rows: event.rows }
            : { t: event.t, data: event.d ?? Buffer.from(event.b, 'base64').toString('latin1') }))
    }
}
const RECORDINGS = [
    ...['flap-both', 'flap-height', 'flap-width', 'height', 'width', 'burst'].map((name) => `claude-337-markers/${name}.jsonl.gz`),
    'claude-345/background-wait.jsonl.gz', 'claude-356/snow-turn.jsonl', 'claude-356/working.jsonl',
    'resize-recordings/e1-idle-resize.jsonl', 'resize-recordings/e6-rows.jsonl'
]
const TRIES = 12

/** Every chunk of the recording, with a look after each one. */
async function play({ steps }: ReturnType<typeof recording>, term: Headless, look: (at: number, step: Step) => boolean | void): Promise<void> {
    for (const [at, step] of steps.entries()) {
        if (step.data === undefined) resizeKeepingBottom(term, step.cols!, step.rows!)
        else await write(term, step.data)
        if (look(at, step) === true) return
    }
}

for (const file of RECORDINGS) {
    test(`T1547 ${file}: current all along; with one step left out, never current with another screen`, async () => {
        const recorded = recording(file)
        const make = (): Headless => new Headless({ ...OPTIONS, ...recorded.size, scrollback: 2_000 })
        const truth: string[] = []
        const whole = make()
        let feeds = 0
        const steps = (whole as any)._core._inputHandler
        const real = steps.lineFeed
        steps.lineFeed = () => { feeds++; return real.call(steps) }
        const clock = { now: 0 }
        const copy = keepDrawing(whole, undefined, () => clock.now)
        await play(recorded, whole, (at, step) => {
            clock.now = step.t
            expect(copy.isCurrent()).toBe(true)
            truth[at] = shows(whole)
        })
        let released = 0
        for (let one = 0; one < Math.min(TRIES, feeds); one++) {
            const term = make()
            const step = failingStep(term)
            const handler = (term as any)._core._inputHandler
            const at = Math.floor((one * feeds) / Math.min(TRIES, feeds))
            const counted = handler.lineFeed
            let n = 0
            handler.lineFeed = () => { step.fail = n++ === at; return counted() }
            const other = keepDrawing(term, undefined, () => clock.now)
            let seen = 0
            await play(recorded, term, (index, { t }) => {
                clock.now = recorded.steps[index + 1]?.t ?? t + 5_000
                if (n <= at || !other.isCurrent()) return
                expect(shows(term)).toBe(truth[index])
                return ++seen > 20
            })
            if (seen > 0) released++
            term.dispose()
        }
        if (/flap|height|width/.test(file)) expect(released).toBeGreaterThan(0)
    })
}

/** TerminalMirror over a pty that is only its events. */
function mirrored(): { mirror: TerminalMirror; print(data: string): void; start(): void; end(): void; fail(): void; events: EventEmitter; host: { owes: boolean } } {
    const events = new EventEmitter()
    const host = { owes: false }
    const mirror = new TerminalMirror({ events, hasTerminal: () => false, getSize: () => ({ cols: 40, rows: 6 }), awaitsScreen: () => host.owes } as never)
    const start = (): void => void events.emit('created', 's', 40, 6)
    start()
    // above what the mirror put in: its whole chunk fails
    const step = failingStep((mirror as any).mirrors.get('s').term)
    return {
        mirror, events, start, host,
        print: (data) => void events.emit('output', 's', data),
        end: () => void events.emit('exited', 's'),
        fail: () => { step.fail = true }
    }
}
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 260))

test('T1547 main types nothing by a screen that lost a step, and does again by a whole one', async () => {
    const { mirror, print, fail } = mirrored()
    print('a')
    expect(await mirror.flush('s')).toBe(true)
    fail()
    print('\r\nb')
    expect(await mirror.flush('s')).toBe(false)
    expect([mirror.isBehind('s'), mirror.isPartial('s')]).toEqual([true, true])
    expect((await mirror.snapshot('s'))?.damage).toBe('modes')
    print('\x1bc' + 'whole')
    await settled()
    expect(await mirror.flush('s')).toBe(true)
    expect([mirror.isBehind('s'), mirror.isPartial('s')]).toEqual([false, false])
    expect(await mirror.snapshot('s')).not.toHaveProperty('damage')
})

test('T1547 since when it is not current does not move with what comes after', async () => {
    const { term, copy, step, clock } = watched()
    expect(copy.lostSince()).toBeNull()
    clock.now = 2_000
    step.fail = true
    await write(term, 'a\r\nb')
    clock.now = 50_000
    step.fail = true
    await write(term, '\r\nc\r\nd')
    expect(copy.lostSince()).toBe(2_000)
    await write(term, WHOLE)
    clock.now = 60_000
    step.fail = true
    await write(term, '\r\ne')
    expect(copy.lostSince()).toBe(60_000)
    await write(term, WHOLE)
    clock.now = 70_000
    expect(copy.lostSince()).toBeNull()
    copy.restored('modes')
    clock.now = 80_000
    copy.restored('text')
    expect(copy.lostSince()).toBe(70_000)
})

test('T1547 a lost step and a screen its host owes: the end of one is not the end of the other', async () => {
    const { mirror, print, fail, host } = mirrored()
    fail()
    print('a\r\nb')
    expect(await mirror.flush('s')).toBe(false)
    const since = mirror.behindSince('s')!
    host.owes = true
    expect(mirror.isBehind('s')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    print('\r\nmore')
    host.owes = false
    expect(await mirror.flush('s')).toBe(false)
    expect(mirror.behindSince('s')).toBe(since)

    host.owes = true
    print('\x1bcwhole')
    await settled()
    expect(await mirror.flush('s')).toBe(false)
    expect(mirror.isBehind('s')).toBe(true)
    host.owes = false
    expect(await mirror.flush('s')).toBe(true)
    expect(mirror.behindSince('s')).toBeNull()

    host.owes = true
    const waiting = mirror.flush('s')
    void mirror.adopt('s', { cols: 40, rows: 6 }, 'history', null, 'text').then(() => { host.owes = false })
    expect(await waiting).toBe(false)
    expect(mirror.isBehind('s')).toBe(true)
    await mirror.adopt('s', { cols: 40, rows: 6 }, 'history')
    expect(await mirror.flush('s')).toBe(true)
})

test('T1547 a copy from the terminal host counts as it does there', async () => {
    const { mirror, print } = mirrored()
    await mirror.adopt('s', { cols: 40, rows: 6 }, 'history', null, 'text')
    await settled()
    expect(await mirror.flush('s')).toBe(false)
    expect((await mirror.snapshot('s'))?.damage).toBe('text')
    print(WHOLE)
    await settled()
    expect(await mirror.flush('s')).toBe(true)
    await mirror.adopt('s', { cols: 40, rows: 6 }, 'history', null, 'modes')
    print(WHOLE)
    await settled()
    expect(await mirror.flush('s')).toBe(false)
    await mirror.adopt('s', { cols: 40, rows: 6 }, 'history')
    expect(await mirror.flush('s')).toBe(true)
    expect(mirror.screen('s')).toEqual(['history'])
})

test('T1547 a copy from the terminal host that is not the program\'s screen does not become it by being drawn', async () => {
    const { mirror } = mirrored()
    const whole = '\x1b[?1049h\x1b[H\x1b[2J\x1b[Hone\r\ntwo'
    await mirror.adopt('s', { cols: 40, rows: 6 }, whole, null, 'text')
    await settled()
    expect(await mirror.flush('s')).toBe(false)
    await mirror.adopt('s', { cols: 40, rows: 6 }, whole, null, 'modes')
    await settled()
    expect((await mirror.snapshot('s'))?.damage).toBe('modes')
})

test('T1547 output still waiting when a new copy comes is not drawn over it', async () => {
    const { mirror, print } = mirrored()
    print('old\r\nold\r\nold')
    await mirror.adopt('s', { cols: 40, rows: 6 }, 'history')
    expect(mirror.screen('s')).toEqual(['history'])
})

const HISTORY = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\r\n')
const every = (mirror: TerminalMirror): string => mirror.logicalTail('s', 100).join('\n')

/** A client of the terminal host over a stand-in host, which answers an attach when `answer` is called. */
function reattached() {
    const { manager, mirror } = app()
    const client = new PtyDaemonClient(ptyDaemonPaths('/nowhere'), { execPath: '', entry: '' }) as any
    const host = { cols: 80, rows: 24, asked: [] as string[], answer: (_cols: number, _rows: number): void => undefined }
    client.socket = {}
    client.send = (m: { t: string; cols: number; rows: number }) => {
        if (m.t !== 'resize') return true
        host.asked.push(`${m.cols}x${m.rows}`)
        Object.assign(host, { cols: m.cols, rows: m.rows })
        queueMicrotask(() => client.dispatch({ t: 'size', id: 's', gen: 'g', cols: m.cols, rows: m.rows }))
        return true
    }
    client.request = () => new Promise((resolve) => {
        host.answer = (cols, rows) => resolve({ ok: true, attach: { id: 's', gen: 'g', pid: 1, snapshot: 'history', cols, rows, exited: false } })
    })
    const pty = new DaemonPty(client, 's', 1, 'g')
    client.ptys.set('s', pty)
    manager.registerPty('s', pty, 80, 24, false)
    const { term } = (mirror as any).mirrors.get('s')
    return { manager, mirror, client, host, pty, main: () => [`${term.cols}x${term.rows}`, manager.getSize('s')] }
}

for (const when of ['before the host answers', 'while main takes the copy']) {
    test(`T1547 attached again, and the window changed ${when}: main, its copy and the pty have the size asked last`, async () => {
        const { manager, client, host, pty, main } = reattached()
        const done = client.reattach(pty)
        const resize = async (): Promise<void> => {
            manager.resizePty('s', 60, 20)
            await Promise.resolve()
        }
        if (when.startsWith('before')) await resize()
        host.answer(80, 24)
        if (when.startsWith('while')) {
            await Promise.resolve()
            await Promise.resolve()
            await resize()
        }
        await done
        expect(main()).toEqual(['60x20', { cols: 60, rows: 20 }])
        expect([host.cols, host.rows]).toEqual([60, 20])

        // the next one starts from nothing asked
        const asked = host.asked.length
        const again = client.reattach(pty)
        host.answer(100, 30)
        await again
        expect(host.asked).toHaveLength(asked)
        expect(main()).toEqual(['100x30', { cols: 100, rows: 30 }])
    })
}

test('T1547 a program started under one that ended prints from where this copy stands', async () => {
    const { mirror, print, end, start } = mirrored()
    await mirror.adopt('s', { cols: 40, rows: 6 }, HISTORY, null, 'text')
    expect(await mirror.flush('s')).toBe(false)
    end()
    expect(await mirror.startOver('s')).toBe(false)
    start()
    print('\r\nnew')
    expect(await mirror.flush('s')).toBe(true)
    expect(every(mirror)).toBe(`${HISTORY.replaceAll('\r', '')}\nnew`)
})

test('T1547 when how it draws was unknown too, the text stays and the rest does not', async () => {
    const { mirror, print, end, start } = mirrored()
    await mirror.adopt('s', { cols: 40, rows: 6 }, `${HISTORY}\x1b[?1049h\x1b[2;4r\x1b[?2004hall of it`, null, 'modes')
    expect(mirror.screen('s').join('')).toContain('all of it')
    end()
    expect(await mirror.startOver('s')).toBe(true)
    start()
    print('\r\nnew')
    expect(await mirror.flush('s')).toBe(true)
    expect(every(mirror)).toBe(`${HISTORY.replaceAll('\r', '')}\nnew`)
    const said = await mirror.snapshot('s')
    expect(said).not.toHaveProperty('damage')
    expect(said!.data).not.toMatch(/\x1b\[\?(1049|2004)h|\x1b\[2;4r/)
})

test('T1547 a copy that lost nothing is left as it is, and one that is gone holds nothing up', async () => {
    const { mirror } = mirrored()
    await mirror.adopt('s', { cols: 40, rows: 6 }, `${HISTORY}\x1b[?2004h`)
    expect(await mirror.startOver('s')).toBe(false)
    expect((await mirror.snapshot('s'))!.data).toContain('\x1b[?2004h')
    expect(await mirror.startOver('not-here')).toBe(false)
    const waiting = mirror.startOver('s')
    mirror.detach('s')
    expect(await waiting).toBe(false)
})

/** A real TerminalManager, its mirror, and what index.ts puts between them; the ptys are stand-ins. */
function app() {
    const manager = new TerminalManager() as any
    manager.redrawViews = (id: string) => void drawnAnew.push(id)
    const terminalMirror = new TerminalMirror(manager)
    const entry = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    const from = entry.indexOf('terminalManager.setHistoryProvider({')
    const wiring = ts.transpile(entry.slice(from, entry.indexOf('\n})\n', from) + 3), { target: ts.ScriptTarget.ES2022 })
    new Function('terminalManager', 'terminalMirror', 'scrollbackStore', 'terminalEventLog', 'ptyDaemon', wiring)(
        manager, terminalMirror, { load: () => null, markDirty: () => undefined }, { record: () => undefined }, {}
    )
    const ptys: { print(data: string): void; end(how: object): void }[] = []
    const open = (owner: string): void => {
        let data: (text: string) => void = () => undefined
        let exit: (how: object) => void = () => undefined
        ptys.push({ print: (text) => data(text), end: (how) => exit(how) })
        manager.registerPty('s', {
            owner, pid: 1, writable: true, attached: true, write: () => undefined, resize: () => undefined,
            onData: (listener: typeof data) => { data = listener }, onExit: (listener: typeof exit) => { exit = listener }
        }, 40, 6, owner === 'app')
    }
    manager.createTerminal = () => open('app')
    return { manager, mirror: terminalMirror, ptys, open }
}

test('T1547 a new shell after the terminal host was lost: main types by its screen again, and the windows draw it anew', async () => {
    const { manager, mirror, ptys, open } = app()
    open('daemon')
    ptys[0].print(HISTORY)
    await mirror.flush('s')
    await mirror.adopt('s', { cols: 40, rows: 6 }, `${HISTORY}\x1b[?1049hall of it`, null, 'modes')
    ptys[0].end({ exitCode: -1, hostLost: true })
    expect(await mirror.flush('s')).toBe(false)
    drawnAnew.length = 0
    manager.writeInput('s', '\r', 'direct')
    await expect.poll(() => ptys.length).toBe(2)
    ptys[1].print('$ ')
    expect(await mirror.flush('s')).toBe(true)
    expect(every(mirror)).toContain('line 0\n')
    expect(every(mirror)).toMatch(/\$$/)
    expect(drawnAnew).toContain('s')
})

test('T1547 «Start a new shell» while the terminal host is silent does the same', async () => {
    const { manager, mirror, ptys, open } = app()
    open('daemon')
    await mirror.adopt('s', { cols: 40, rows: 6 }, `${HISTORY}\x1b[?1049hall of it`, null, 'modes')
    manager.terminals.delete('s')
    Object.assign(manager, { daemon: { markAbandoned: () => undefined, abandonedIds: () => new Set() }, adoptable: new Promise(() => undefined) })
    const opened = manager.openPty('s', '/', 40, 6)
    manager.startFresh('s')
    await opened
    expect(ptys).toHaveLength(2)
    expect(await mirror.flush('s')).toBe(true)
    expect(every(mirror)).toContain('line 0\n')
})

for (const whose of ['another Mac\'s session', 'a session another Mac opened here']) {
    test(`T1547 ${whose} is taken over with what its host says of the copy`, async () => {
        const { manager, mirror } = app()
        const taken = {
            attach: { snapshot: 'history', cols: 40, rows: 6, damage: 'text' },
            pty: { owner: 'daemon', pid: 1, writable: true, attached: true, onData: () => undefined, onExit: () => undefined, write: () => undefined, resize: () => undefined, confirmAttached: () => undefined }
        }
        const host = { attach: async () => taken }
        if (whose.startsWith('another')) {
            manager.setRemoteDaemons({ client: () => host, route: () => null })
            await manager.openRemotePty('s', { target: 'mini' }, 40, 6)
        } else {
            manager.daemon = host
            await manager.openForeignPty('s')
        }
        expect(mirror.screen('s')).toEqual(['history'])
        expect(await mirror.flush('s')).toBe(false)
    })
}

test('T1547 a step lost while the program in front is looked at: no words, and no Enter after them', async () => {
    const sendWhenLostAt = async (at: number): Promise<{ keys: string[]; error: unknown }> => {
        const { manager, mirror, ptys, open } = app()
        open('app')
        const keys: string[] = []
        const box = (typed: string): string => `\x1b[2J\x1b[H${'─'.repeat(30)}\r\n❯ ${typed}\r\n${'─'.repeat(30)}`
        manager.terminals.get('s').write = (data: string) => {
            keys.push(data)
            ptys[0].print(box(data === '\r' ? '' : data))
        }
        ptys[0].print(box(''))
        const step = failingStep((mirror as any).mirrors.get('s').term)
        let looks = 0
        Object.assign(manager, {
            foregroundProgram: async () => 'claude', hasChildProcess: async () => true,
            foregroundBotProcess: async () => {
                if (++looks === at) {
                    step.fail = true
                    ptys[0].print('\r\nmore')
                }
                return '42:10'
            }
        })
        const workspaces = [{ id: 'w', path: '/w', sessions: [{ id: 's', name: 'one', cliToolName: 'claude' }] }]
        const api = new ControlApiService({ store: { get: () => workspaces, set: () => undefined }, terminals: manager, mirror, hookStatus: () => null, broadcast: () => undefined } as never)
        const error = await api.sendInput('s', { text: 'the words', requireForeground: true }).then(() => null, (e: unknown) => e)
        return { keys, error }
    }
    const before = await sendWhenLostAt(1)
    expect(before.keys).toEqual([])
    expect(before.error).toMatchObject({ code: 'screen_behind', details: { written: false } })
    const between = await sendWhenLostAt(2)
    expect(between.keys).toEqual(['the words'])
    expect(between.error).toMatchObject({ code: 'screen_behind', details: { written: true } })
    expect(await sendWhenLostAt(0)).toEqual({ keys: ['the words', '\r'], error: null })
})
