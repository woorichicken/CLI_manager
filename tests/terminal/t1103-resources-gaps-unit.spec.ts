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
 * CLI Manager switched, quit, put to sleep, failing and short of disk in every order, against what really went on.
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

/** CLI Manager's days, one tick at a time, with what went on written beside. */
class Life {
    clock = 0
    history: ResourceHistory | null = null
    on = true
    asleep = false
    failed = false
    full = false
    truth: Array<Set<ResourceGapWhy | 'going'>> = []
    private sinceHelper = 0

    constructor(private readonly dir: string) {
        this.launch()
    }

    get ms(): number { return T0 + this.clock * TICK }
    get running(): boolean { return !!this.history && this.on && !this.failed }

    launch(): void {
        this.history = new ResourceHistory({ dir: this.dir, helperPath: '/bin/sh', enabled: () => this.on, macName: () => 'Test Mac', sessions: () => new Map(), knownAtStart: () => [], reportsDir: path.join(this.dir, 'none'), now: () => this.ms })
        this.history.apply()
        this.sinceHelper = 0
    }

    pass(ticks: number): void {
        for (let i = 0; i < ticks; i++) {
            this.clock++
            const now = new Set<ResourceGapWhy | 'going'>()
            if (!this.history) now.add('app-closed')
            if (!this.on) now.add('recording-off')
            if (this.failed) now.add('recorder-failed')
            if (this.asleep || this.full) now.add('asleep-or-paused')
            if (!now.size) now.add('going')
            this.truth[this.clock] = now
            if (this.running && !this.asleep) this.history!.take(this.reading())
        }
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
        switch: { can: () => !!this.history && !this.asleep, turn: () => { this.on = !this.on; this.failed = false; this.sinceHelper = 0; this.history!.apply() } },
        app: { can: () => !this.asleep, turn: () => { if (this.history) { this.history.stop(); this.history = null; this.failed = false } else this.launch() } },
        sleep: { can: () => !!this.history, turn: () => { this.asleep = !this.asleep } },
        fail: {
            can: () => this.failed ? !this.asleep : this.running && !this.asleep,
            turn: () => {
                this.failed = !this.failed
                this.sinceHelper = 0
                if (this.failed) (this.history as unknown as { helper: { options: { onEnd(gaveUp: boolean): void } } }).helper.options.onEnd(true)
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
            for (let tick = Math.ceil((gap.from - T0) / TICK) + 1; tick <= (gap.to - T0) / TICK; tick++) {
                const around = this.truth.slice(Math.max(1, tick - near), tick + near + 1)
                if (!around.some((then) => then.has('going') || then.has(gap.why as ResourceGapWhy))) wrong.push(`${gap.why} at ${tick}: ${[...this.truth[tick]].join('+')}`)
            }
        }
        this.history!.stop()
        return wrong
    }
}

const SHORT = 1
const LONG = 48
const TURNS = ['switch', 'app', 'sleep', 'fail', 'disk']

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
        return first ? `${steps.map(([name, ticks]) => `${name}${ticks === SHORT ? '' : ' …'}`).join(' → ')}: ${first}` : ''
    }

    test('three in a row, each a moment or twelve minutes long', () => {
        test.setTimeout(120_000)
        const steps = TURNS.flatMap((turn) => [SHORT, LONG].map((ticks): [string, number] => [turn, ticks]))
        const told: string[] = []
        for (const a of steps) for (const b of steps) for (const c of steps) {
            const one = live([a, b, c])
            if (one !== null) told.push(one)
        }
        expect(told.length).toBeGreaterThan(400)
        expect(told.filter(Boolean)).toEqual([])
    })

    test('eight in a row, by a fixed throw of dice', () => {
        test.setTimeout(120_000)
        let seed = 1224
        const dice = (sides: number): number => (seed = (seed * 48_271) % 2_147_483_647) % sides
        const told: string[] = []
        while (told.length < 150) {
            const one = live(Array.from({ length: 8 }, (): [string, number] => [TURNS[dice(TURNS.length)], dice(2) ? SHORT : LONG]))
            if (one !== null) told.push(one)
        }
        expect(told.filter(Boolean)).toEqual([])
    })

    test('a mark that could not be written is written with the next reading, in its order', () => {
        const life = new Life(path.join(dir, 'locked'))
        life.pass(LONG)
        const { log } = life.history as unknown as { log: { addEvent: (...args: unknown[]) => void } }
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
