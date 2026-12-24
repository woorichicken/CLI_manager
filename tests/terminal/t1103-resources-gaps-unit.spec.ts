import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SystemRow } from '../../src/main/resources/condense'
import type { HelperTick } from '../../src/main/resources/helperLines'
import { gapsOf, WHY_EMPTY, type Began, type Next, type RecordingMark } from '../../src/main/resources/history'
import { ResourceHelper } from '../../src/main/resources/ResourceHelper'
import { ResourceHistory } from '../../src/main/resources/ResourceHistory'
import type { ResourceGapWhy } from '../../src/shared/resources'

/**
 * T1103 — why a stretch of the resource history is empty (decision 0038), without Electron: the rule's own table, then
 * CLI Manager switched, quit, killed, put to sleep, failing and short of disk in every order, against what really went on.
 */

const T0 = 1_800_000_000_000
const TICK = 15_000
const MINUTE = 60_000
const GB = 1000 ** 3
const at = (minute: number): number => T0 + minute * MINUTE
const row = (minute: number): SystemRow => ({ at: at(minute), ms: MINUTE, cpu: 10, cpuPeak: 12, demand: 10, compressed: 0, swap: 0, swapPeak: 0, pressure: 1, diskFree: 500 * GB, memTotal: 32 * 1024 ** 3, diskTotal: 1000 * GB })
const rowsOf = (from: number, to: number): SystemRow[] => Array.from({ length: to - from }, (_, i) => row(from + i + 1))

const MARKS: Record<string, (minute: number) => RecordingMark> = {
    started: (m) => ({ at: at(m), kind: 'started', afterRestart: false }),
    off: (m) => ({ at: at(m), kind: 'stopped', why: 'off' }),
    failed: (m) => ({ at: at(m), kind: 'stopped', why: 'failed' }),
    closed: (m) => ({ at: at(m), kind: 'stopped', why: 'closed' }),
    'on again': (m) => ({ at: at(m), kind: 'resumed', after: 'off' }),
    'runs again': (m) => ({ at: at(m), kind: 'resumed', after: 'failed' })
}
type Mark = [mark: string, minute: number]
type Told = [from: number, to: number, why: ResourceGapWhy]

test('T1103 the rule: every beginning with every next mark', () => {
    const asleep = 'asleep-or-paused'
    const rule: Record<Began, Record<Next, ResourceGapWhy>> = {
        //        started again                resumed after off                      resumed after failed                      stopped                    nothing
        going: { started: 'app-closed', 'resumed after off': 'recording-off', 'resumed after failed': 'recorder-failed', stopped: asleep, nothing: asleep },
        off: { started: 'recording-off', 'resumed after off': 'recording-off', 'resumed after failed': 'recording-off', stopped: 'recording-off', nothing: 'recording-off' },
        failed: { started: 'recorder-failed', 'resumed after off': 'recorder-failed', 'resumed after failed': 'recorder-failed', stopped: 'recorder-failed', nothing: 'recorder-failed' },
        closed: { started: 'app-closed', 'resumed after off': 'app-closed', 'resumed after failed': 'app-closed', stopped: 'app-closed', nothing: 'app-closed' }
    }
    expect(WHY_EMPTY).toEqual(rule)
})

const CASES: Array<{ what: string; marks: Mark[]; told: Told[]; again?: number }> = [
    { what: 'asleep', marks: [], told: [[10, 600, 'asleep-or-paused']] },
    { what: 'quit and started', marks: [['closed', 10], ['started', 599]], told: [[10, 600, 'app-closed']] },
    { what: 'killed and started', marks: [['started', 599]], told: [[10, 600, 'app-closed']] },
    { what: 'off and on', marks: [['off', 10.5], ['on again', 600]], told: [[10, 600, 'recording-off']] },
    { what: 'still off', marks: [['off', 10.5]], told: [[10, 600, 'recording-off']] },
    { what: 'gave up, went on', marks: [['failed', 10.5], ['runs again', 600]], told: [[10, 600, 'recorder-failed']] },
    { what: 'gave up, then switched off and on', marks: [['failed', 10.5], ['off', 25], ['on again', 600]], told: [[10, 25, 'recorder-failed'], [25, 600, 'recording-off']] },
    { what: 'gave up, then quit', marks: [['failed', 10.5], ['closed', 25], ['started', 600]], told: [[10, 25, 'recorder-failed'], [25, 600, 'app-closed']] },
    { what: 'off and on, quit before a minute was written', marks: [['off', 10.5], ['on again', 20], ['closed', 20.3], ['started', 600]], told: [[10, 20.3, 'recording-off'], [20.3, 600, 'app-closed']] },
    { what: 'the same within a minute: the long part speaks', marks: [['off', 10.2], ['on again', 10.4], ['closed', 10.6], ['started', 600]], told: [[10, 600, 'app-closed']] },
    { what: 'slept, and switched off on waking', marks: [['off', 490], ['on again', 600]], told: [[10, 490, 'asleep-or-paused'], [490, 600, 'recording-off']] },
    { what: 'slept, and quit on waking', marks: [['closed', 490], ['started', 600]], told: [[10, 490, 'asleep-or-paused'], [490, 600, 'app-closed']] },
    { what: 'started, and gave up before the first reading', marks: [['closed', 10], ['started', 560], ['failed', 560.6], ['runs again', 600]], told: [[10, 560.6, 'app-closed'], [560.6, 600, 'recorder-failed']] },
    { what: 'on again, and the disk was full for an hour', marks: [['off', 10.5], ['on again', 540]], told: [[10, 540, 'recording-off'], [540, 600, 'asleep-or-paused']] },
    { what: 'a stop with minutes recorded after it explains nothing', marks: [['off', 5]], told: [[10, 600, 'asleep-or-paused']] }
]
for (const { what, marks, told } of CASES) test(`T1103 ${what}`, () => {
    const all = marks.map(([mark, minute]) => MARKS[mark](minute))
    const gaps = gapsOf([...rowsOf(0, 10), ...rowsOf(600, 610)], T0, at(610), all, T0)
    expect(gaps).toEqual(told.map(([from, to, why]) => ({ from: at(from), to: at(to), why })))
})

test('T1103 a part of a stretch asked for alone says what the whole would', () => {
    const marks = [MARKS.closed(20.3), MARKS.started(600)]
    expect(gapsOf([], at(100), at(200), [MARKS.off(10.5), MARKS['on again'](20), ...marks], T0).map((g) => g.why)).toEqual(['app-closed'])
    expect(gapsOf([], at(12), at(18), [MARKS.off(10.5), MARKS['on again'](20), ...marks], T0).map((g) => g.why)).toEqual(['recording-off'])
})

type State = ResourceGapWhy | 'going'
/** The parts of the service a life needs that no caller has: the helper that ends, and an app that is gone without a word. */
interface Inside { helper: { options: { onEnd(gaveUp: boolean): void } }; halt(): void; expiry: ReturnType<typeof setInterval>; log: { open(): void; lastAt(): number | null; marks(): RecordingMark[]; addEvent(...args: unknown[]): void } }

/** CLI Manager's days with what went on written beside. */
class Life {
    clock = 0
    history: ResourceHistory | null = null
    on = true
    asleep = false
    failed = false
    full = false
    truth: Array<{ at: number; was: Set<State> }> = []
    /** Killed after the helper gave up: nothing tells when «stopped» became «closed». */
    private killedFailed = false
    /** The helper is tried again and has read nothing yet: recording has not gone on. */
    private trying = false
    private sinceHelper = 0

    constructor(private readonly dir: string) {
        this.launch()
    }

    get ms(): number { return T0 + this.clock * TICK }
    get inside(): Inside { return this.history as unknown as Inside }
    get running(): boolean { return !!this.history && this.on && !this.failed }

    launch(): void {
        this.history = new ResourceHistory({ dir: this.dir, helperPath: '/bin/sh', enabled: () => this.on, macName: () => 'Test Mac', sessions: () => new Map(), knownAtStart: () => [], reportsDir: path.join(this.dir, 'none'), now: () => this.ms })
        this.history.apply()
        this.sinceHelper = 0
        this.killedFailed = false
    }

    /** 0: a few seconds, in which nothing is read. */
    pass(ticks: number): void {
        if (!ticks) this.clock += 0.25
        for (let i = 0; i < ticks; i++) {
            this.clock++
            const now = new Set<State>()
            if (!this.history) now.add('app-closed')
            if (!this.on) now.add('recording-off')
            if (this.failed || this.killedFailed || this.trying) now.add('recorder-failed')
            if (this.asleep || this.full) now.add('asleep-or-paused')
            if (!now.size) now.add('going')
            this.truth.push({ at: this.clock, was: now })
            if (this.running && !this.asleep) {
                this.history!.take(this.reading())
                this.trying = false
            }
        }
    }

    /** A power cut or `kill -9`: no mark, and nothing in memory is kept. */
    private kill(): void {
        const { log } = this.inside
        log.open()
        const written = Math.max(log.lastAt() ?? 0, log.marks().at(-1)?.at ?? 0)
        // decision 0038, «not told apart»: with nothing written since, a sleep or a full disk is one with the time closed
        for (const { at: when, was } of this.truth) if (T0 + when * TICK > written && was.has('asleep-or-paused')) was.add('app-closed')
        this.killedFailed = this.failed || this.trying
        this.trying = false
        this.failed = this.asleep = false
        clearInterval(this.inside.expiry)
        this.inside.halt()
        this.history = null
    }

    private reading(): HelperTick {
        const minute = this.sinceHelper++ % 4 === 0
        return {
            system: { at: this.ms, cpuPermille: 100, memTotal: 32 * 1024 ** 3, demand: 1, used: 1, compressed: 0, swapUsed: 0, swapTotal: 0, pressure: 1, diskFree: (this.full ? 1 : 100) * GB, diskTotal: 1000 * GB, cores: 12, bootAt: T0 - 86_400_000, helperCpuMs: 1 },
            named: [], own: [{ pid: 7, ppid: 1, start: 1, cpuMs: 1, reapedMs: 0, memKB: 1 }], minute, others: minute ? [{ pid: 1, ppid: 0, cpuMs: 1, residentKB: 1 }] : null, footprints: null
        }
    }

    /** What can happen now; each turns one thing round. */
    readonly turns: Record<string, { can: () => boolean; turn: () => void }> = {
        switch: { can: () => !!this.history && !this.asleep, turn: () => { this.on = !this.on; this.failed = this.trying = false; this.sinceHelper = 0; this.history!.apply() } },
        app: { can: () => !this.asleep, turn: () => { if (this.history) { this.history.stop(); this.history = null; this.failed = this.trying = false } else this.launch() } },
        kill: { can: () => !!this.history, turn: () => this.kill() },
        sleep: { can: () => !!this.history, turn: () => { this.asleep = !this.asleep } },
        fail: {
            can: () => this.failed ? !this.asleep : this.running && !this.asleep,
            turn: () => {
                this.failed = !this.failed
                this.trying = !this.failed
                this.sinceHelper = 0
                if (this.failed) this.inside.helper.options.onEnd(true)
                else this.history!.apply()
            }
        },
        disk: { can: () => true, turn: () => { this.full = !this.full } }
    }

    /** Ticks whose empty stretch is given a reason that was not so then, nor within the three minutes around. */
    lies(): string[] {
        if (!this.history) this.launch()
        const wrong: string[] = []
        const near = 12
        for (const gap of this.history!.history({ from: T0, to: this.ms }).gaps) {
            this.truth.forEach(({ at: when, was }, index) => {
                if (T0 + (when - 1) * TICK < gap.from || T0 + when * TICK > gap.to) return
                const around = this.truth.slice(Math.max(0, index - near), index + near + 1).filter((then) => Math.abs(then.at - when) <= near)
                if (!around.some((then) => then.was.has('going') || then.was.has(gap.why))) wrong.push(`${gap.why} at ${when}: ${[...was].join('+')}`)
            })
        }
        this.history!.stop()
        return wrong
    }
}

const MOMENT = 0
const SHORT = 1
const LONG = 48
const TURNS = ['switch', 'app', 'kill', 'sleep', 'fail', 'disk']
const LASTS = [MOMENT, SHORT, LONG]
const LENGTHS: Record<number, string> = { [MOMENT]: '', [SHORT]: ' .', [LONG]: ' …' }

test.describe('T1103 every order of things', () => {
    let dir = ''
    const { start, stop } = ResourceHelper.prototype
    test.beforeAll(() => {
        ResourceHelper.prototype.start = () => undefined
        ResourceHelper.prototype.stop = () => undefined
    })
    test.afterAll(() => Object.assign(ResourceHelper.prototype, { start, stop }))
    test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1103-')) })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    let lives = 0
    /** null: such an order cannot be. */
    function live(steps: Array<[turn: string, ticks: number]>): string | null {
        const life = new Life(path.join(dir, `life-${lives++}`))
        life.pass(LONG)
        for (const [name, ticks] of steps) {
            const { can, turn } = life.turns[name]
            if (!can()) {
                life.history?.stop()
                return null
            }
            turn()
            life.pass(ticks)
        }
        const [first] = life.lies()
        return first ? `${steps.map(([name, ticks]) => `${name}${LENGTHS[ticks]}`).join(' → ')}: ${first}` : ''
    }

    test('three in a row, each a moment, one reading or twelve minutes long', () => {
        test.setTimeout(120_000)
        const steps = TURNS.flatMap((turn) => LASTS.map((ticks): [string, number] => [turn, ticks]))
        const told: string[] = []
        for (const a of steps) for (const b of steps) for (const c of steps) {
            const one = live([a, b, c])
            if (one !== null) told.push(one)
        }
        expect(told.length).toBeGreaterThan(1_500)
        expect(told.filter(Boolean)).toEqual([])
    })

    test('eight in a row, by a fixed throw of dice', () => {
        test.setTimeout(120_000)
        let seed = 1224
        const dice = (sides: number): number => (seed = (seed * 48_271) % 2_147_483_647) % sides
        const told: string[] = []
        while (told.length < 150) {
            const one = live(Array.from({ length: 8 }, (): [string, number] => [TURNS[dice(TURNS.length)], LASTS[dice(LASTS.length)]]))
            if (one !== null) told.push(one)
        }
        expect(told.filter(Boolean)).toEqual([])
    })

    test('a mark that could not be written is written with the next reading, in its order', () => {
        const life = new Life(path.join(dir, 'locked'))
        life.pass(LONG)
        const { log } = life.inside
        const write = log.addEvent
        log.addEvent = () => { throw new Error('locked') }
        life.turns.switch.turn()
        life.pass(LONG)
        life.turns.switch.turn()
        life.pass(3)
        log.addEvent = write
        life.pass(LONG)
        const view = life.history!.history({ from: T0, to: life.ms })
        expect(view.gaps.map((gap) => gap.why)).toEqual(['recording-off'])
        expect(view.events.map((event) => event.kind)).toEqual(['recording-resumed', 'recording-stopped', 'app-started'])
        life.turns.sleep.turn()
        life.pass(LONG)
        life.turns.sleep.turn()
        life.pass(LONG)
        expect(life.history!.history({ from: T0, to: life.ms }).gaps.map((gap) => gap.why)).toEqual(['recording-off', 'asleep-or-paused'])
        life.history!.stop()
    })

    test('switched off while nothing can be written: quitting writes it', () => {
        const life = new Life(path.join(dir, 'quit'))
        life.pass(LONG)
        const { log } = life.inside
        const write = log.addEvent
        log.addEvent = () => { throw new Error('locked') }
        life.turns.switch.turn()
        log.addEvent = write
        life.pass(LONG)
        life.turns.app.turn()
        life.pass(LONG)
        life.turns.app.turn()
        life.pass(LONG)
        expect(life.history!.history({ from: T0, to: life.ms }).gaps.map((gap) => gap.why)).toEqual(['recording-off'])
        life.history!.stop()
    })

    test('killed, and started a few seconds ago: closed, before any minute is written', () => {
        const life = new Life(path.join(dir, 'killed'))
        life.pass(LONG)
        life.turns.kill.turn()
        life.pass(LONG)
        life.turns.app.turn()
        for (let reading = 0; reading < 6; reading++) {
            life.pass(1)
            expect(life.history!.history({ from: T0, to: life.ms }).gaps.map((gap) => gap.why), `${reading + 1} readings later`).toEqual(['app-closed'])
        }
        life.history!.stop()
    })

    test('switched on, and quit before the first reading: closed from then on', () => {
        const life = new Life(path.join(dir, 'on-quit'))
        life.pass(LONG)
        life.turns.switch.turn()
        life.pass(LONG)
        life.turns.switch.turn()
        life.pass(MOMENT)
        life.turns.app.turn()
        life.pass(LONG)
        life.turns.app.turn()
        life.pass(LONG)
        expect(life.history!.history({ from: T0, to: life.ms }).gaps.map((gap) => gap.why)).toEqual(['recording-off', 'app-closed'])
        life.history!.stop()
    })

    test('started with the recording off: nothing says it was switched off then, and quitting is not told', () => {
        const life = new Life(path.join(dir, 'off'))
        life.pass(LONG)
        life.turns.app.turn()
        life.on = false
        life.pass(LONG)
        life.turns.app.turn()
        life.pass(LONG)
        life.turns.switch.turn()
        life.pass(LONG)
        const view = life.history!.history({ from: T0, to: life.ms })
        expect(view.gaps.map((gap) => gap.why)).toEqual(['app-closed', 'recording-off'])
        expect(view.events.map((event) => event.kind)).toEqual(['recording-resumed', 'app-started', 'app-started'])
        life.history!.stop()
    })
})
