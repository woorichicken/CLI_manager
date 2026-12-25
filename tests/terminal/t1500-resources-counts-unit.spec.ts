import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { HelperTick, OtherProcess, OwnProcess } from '../../src/main/resources/helperLines'
import { condenseUsers, packUsers, unpackUsers, type UserRow } from '../../src/main/resources/condense'
import { kept, ResourceHistory } from '../../src/main/resources/ResourceHistory'
import { ResourceTally, type TallySession } from '../../src/main/resources/ResourceTally'
import { SessionsByPid } from '../../src/main/resources/sessionsByPid'

/**
 * T1500 — the resource history: numbers and names that were told as if they were right (decision 0038). Without Electron and without the helper: the
 * ticks are made up, as in T1100, whose small tools are repeated here because that file exports none.
 *
 * «keeps» in a title: true before a fix and after it.
 */

const T0 = 1_800_000_000_000
const TICK = 15_000
const TICKS_A_MINUTE = 4
const MINUTE = TICK * TICKS_A_MINUTE
const DAY = 86_400_000
const CORES = 12
const GB = 1000 ** 3
const MIB = 1024 ** 2
const VIDEO: TallySession = { id: 's-video', name: 'Video render', workspace: 'brand' }
const TALK: TallySession = { id: 's-talk', name: 'Talk', workspace: 'cli' }
const LAUNCHD: OtherProcess = { pid: 1, ppid: 0, cpuMs: 0, residentKB: 1024 }

const own = (pid: number, ppid: number, memMB: number, more: Partial<OwnProcess> = {}): OwnProcess => ({ pid, ppid, start: T0 - 3_600_000 + pid, cpuMs: 0, reapedMs: 0, memKB: memMB * 1024, ...more })
const other = (pid: number, ppid: number, cpuMs: number): OtherProcess => ({ pid, ppid, cpuMs, residentKB: 10 * 1024 })

/** The tick `n` after T0; `others` only on the one that ends a minute, as the helper sends them. */
function tick(n: number, mine: OwnProcess[], others: OtherProcess[] = [], paths: Record<number, string> = {}): HelperTick {
    const minute = n % TICKS_A_MINUTE === 0
    return {
        system: { at: T0 + n * TICK, cpuPermille: 100, memTotal: 32 * 1024 ** 3, demand: 20 * 1024 ** 3, used: 18 * 1024 ** 3, compressed: 0, swapUsed: 0, swapTotal: 0, pressure: 1, diskFree: 100 * GB, diskTotal: 1000 * GB, cores: CORES, bootAt: T0 - DAY, helperCpuMs: 1 },
        named: Object.entries(paths).map(([pid, file]) => ({ pid: Number(pid), start: mine.find((p) => p.pid === Number(pid))?.start ?? 0, path: file })),
        own: mine, minute, others: minute ? [LAUNCHD, ...others] : null, footprints: null
    }
}

test.describe('T1500 CPU of what ran as root under a session (sudo)', () => {
    const SHELL = 10
    const SUDO = 50
    const WORK = 51
    const shells = new Map([[SHELL, VIDEO]])
    const shell = (reapedMs = 0): OwnProcess => own(SHELL, 5, 5, { reapedMs })

    /** What the session is told to have used, minute by minute: its CPU time in ms, and the highest peak in percent. */
    function told(ticks: HelperTick[]): { ms: number; peak: number } {
        const tally = new ResourceTally()
        const sum = { ms: 0, peak: 0 }
        for (const one of ticks) {
            const row = tally.take(one, shells)?.rows.find((entry) => entry.key === `session:${VIDEO.id}`)
            if (!row) continue
            sum.ms += ((row.cpu ?? 0) / 100) * MINUTE
            sum.peak = Math.max(sum.peak, row.cpuPeak ?? 0)
        }
        return sum
    }

    const BEFORE_FIRST_LOOK = 1_000
    const AFTER_LAST_LOOK = 5_000
    const MINUTES_SEEN = 10
    /** One core for ten minutes. The shell's reaped time holds all of it once the command has ended. */
    const SEEN = MINUTES_SEEN * MINUTE
    const WHOLE = BEFORE_FIRST_LOOK + SEEN + AFTER_LAST_LOOK

    function longRun(): HelperTick[] {
        const lastLook = (MINUTES_SEEN + 1) * TICKS_A_MINUTE
        const ticks: HelperTick[] = []
        for (let n = 0; n <= lastLook; n++) {
            const minutes = n / TICKS_A_MINUTE - 1
            ticks.push(tick(n, [shell()], n ? [other(SUDO, SHELL, 0), other(WORK, SUDO, BEFORE_FIRST_LOOK + minutes * MINUTE)] : []))
        }
        // it ended after the last look at other users' programs: root's are gone from the next look, the shell reaped them at once
        for (let n = lastLook + 1; n <= lastLook + 2 * TICKS_A_MINUTE; n++) ticks.push(tick(n, [shell(WHOLE)]))
        return ticks
    }

    test('ten minutes of one core are ten minutes, also after the command ended', () => {
        expect(told(longRun()).ms).toBeLessThanOrEqual(WHOLE)
    })

    test('no session has a peak over every core of the Mac', () => {
        expect(told(longRun()).peak).toBeLessThanOrEqual(CORES * 100)
    })

    test('keeps: what was seen while it ran is told', () => {
        expect(told(longRun()).ms).toBeGreaterThanOrEqual(SEEN)
    })

    test('keeps: a command as root that came and went between two looks is counted, once', () => {
        const SHORT = 3_000
        const ticks = Array.from({ length: 2 * TICKS_A_MINUTE + 1 }, (_, n) => tick(n, [shell(n > 1 ? SHORT : 0)]))
        expect(told(ticks).ms).toBeCloseTo(SHORT, 3)
    })

    /** One core from `from` to `to`, seconds after T0; the shell reaps it as it ends. */
    function rootRun(from: number, to: number, failedLooks: number[] = []): HelperTick[] {
        const last = (Math.ceil(to / 60) + 2) * TICKS_A_MINUTE
        return Array.from({ length: last + 1 }, (_, n) => {
            const s = (n * TICK) / 1000
            const one = tick(n, [shell(s >= to ? (to - from) * 1000 : 0)], s >= from && s < to ? [other(WORK, SHELL, (s - from) * 1000)] : [])
            return failedLooks.includes(s) ? { ...one, others: null } : one
        })
    }

    for (const [from, to] of [[5, 70], [5, 125], [50, 130], [5, 310], [65, 190]]) {
        test(`one core from second ${from} to ${to} is ${to - from} seconds, the part before the first look too`, () => {
            expect(told(rootRun(from, to)).ms / 1000).toBeCloseTo(to - from, 3)
        })
    }

    test('the same when the look that would have seen it first failed', () => {
        expect(told(rootRun(5, 200, [60])).ms / 1000).toBeCloseTo(195, 3)
    })

    test('keeps: what it used before the recording began is not told', () => {
        const ticks = Array.from({ length: 2 * TICKS_A_MINUTE + 1 }, (_, n) => tick(n, [shell()], [other(WORK, SHELL, 3_600_000 + n * TICK)]))
        expect(told(ticks).ms).toBeCloseTo(2 * MINUTE, 3)
    })

    test('a program of one\'s own that ends while one of root runs is told in the same minute, and nothing twice when root\'s ends', () => {
        const [BUILD, TOOK] = [60, 9_000]
        const look = 2 * TICKS_A_MINUTE
        const root = (n: number): OtherProcess[] => (n <= look ? [other(SUDO, SHELL, 1_000 + n * TICK)] : [])
        const rootTook = 1_000 + look * TICK
        const ticks = Array.from({ length: 4 * TICKS_A_MINUTE + 1 }, (_, n) => {
            const reaped = (n >= 5 ? TOOK : 0) + (n > look ? rootTook : 0)
            const build = n >= 3 && n < 5 ? [own(BUILD, SHELL, 50, { start: T0 + 3 * TICK - 1_000, cpuMs: (n - 2) * 3_000 })] : []
            return tick(n, [shell(reaped), ...build], root(n))
        })
        const upToLook = told(ticks.slice(0, look + 1)).ms
        expect(upToLook).toBeCloseTo(TOOK + look * TICK, 3)
        expect(told(ticks).ms).toBeCloseTo(upToLook, 3)
    })

    test('a child reaped long after it ended does not come with its whole life at once', () => {
        const [CHILD, LIFE] = [70, 20 * MINUTE * CORES]
        const ticks = Array.from({ length: 8 * TICKS_A_MINUTE + 1 }, (_, n) => tick(n, [shell(n >= 7 * TICKS_A_MINUTE ? LIFE : 0), ...(n < 4 ? [own(CHILD, SHELL, 5, { cpuMs: LIFE })] : [])]))
        const { peak, ms } = told(ticks)
        expect(peak).toBeLessThanOrEqual(CORES * 100)
        expect(ms).toBeLessThanOrEqual(CORES * TICK)
    })
})

test.describe('T1500 what is not measured is not told as something else', () => {
    test('a minute without a look at other users\' programs, right after waking, keeps their names', () => {
        const tally = new ResourceTally()
        const server = { ...other(80, 1, 1_000), residentKB: 200 * 1024 }
        const named = tick(0, [], [server], { 1: '/sbin/launchd', 80: '/System/Library/PrivateFrameworks/x/WindowServer' })
        tally.take(named, new Map())
        tally.pause()
        tally.take({ ...tick(4, []), others: null }, new Map())
        const names = tally.take(tick(8, [], [server]), new Map())!.rows.map((row) => row.name)
        expect(names).toContain('WindowServer')
        expect(names).not.toContain('unknown')
    })

    const user = (cpu: number | null): UserRow => ({ who: 1, programs: 0, processes: 1, cpu, cpuPeak: cpu, memMB: 10, memPeakMB: 10, known: 'exact' })

    test('in five minutes made one, a minute not measured is not 0%; one it was not there for is', () => {
        const stretch = (...users: UserRow[]): { ms: number; users: UserRow[] } => ({ ms: MINUTE, users })
        expect(condenseUsers([stretch(user(null)), stretch(user(2_000))])[0].cpu).toBe(2_000)
        expect(condenseUsers([stretch(), stretch(user(2_000))])[0].cpu).toBe(1_000)
        expect(condenseUsers([stretch(user(null))])[0].cpu).toBeNull()
    })

    test.describe('a look at other users\' programs that failed', () => {
        const BACKUP = 90
        /** One core all along, as the log keeps it: minute by minute, then five made one. */
        function minutes(failed: number[], count = 5): Array<{ ms: number; users: UserRow[] }> {
            const tally = new ResourceTally()
            const found: Array<{ ms: number; users: UserRow[] }> = []
            for (let n = 0; n <= count * TICKS_A_MINUTE; n++) {
                const one = tick(n, [], [{ ...other(BACKUP, 1, 5_000 + n * TICK), residentKB: 500 * 1024 }], n ? {} : { [BACKUP]: '/usr/libexec/backupd' })
                const stretch = tally.take(failed.includes(n / TICKS_A_MINUTE) ? { ...one, others: null } : one, new Map())
                if (!stretch || stretch.from === null) continue
                const users = kept(stretch.rows).filter((row) => row.name === 'backupd').map((row): UserRow => ({ ...row, who: 1, programs: 0 }))
                found.push({ ms: MINUTE, users: unpackUsers(packUsers(users)) })
            }
            return found
        }
        const cpuOf = (stretches: Array<{ ms: number; users: UserRow[] }>): number | null => condenseUsers(stretches)[0].cpu

        for (const failed of [[2], [2, 3], [1, 2, 3, 4], [1, 3]]) {
            test(`minute ${failed.join(', ')}: its time comes with the next look, and the five minutes are 100%`, () => {
                const found = minutes(failed)
                expect(found.map(({ users }) => users[0].cpu === null)).toEqual([1, 2, 3, 4, 5].map((n) => failed.includes(n)))
                expect(cpuOf(found)).toBe(1_000)
            })
        }

        test('the last of the five: what was measured is told, and its time is not taken for 0%', () => {
            expect(cpuOf(minutes([5]))).toBe(1_000)
        })

        test('the first look of all failed: there is nothing to compare the second with, which is not 0%', () => {
            const found = minutes([0])
            expect(found[0].users[0].cpu).toBeNull()
            expect(cpuOf(found)).toBe(1_000)
        })

        test('keeps: rows written before are read as they were', () => {
            expect(unpackUsers('[[1,0,1,null,null,10,10,0]]')).toEqual([user(null)])
        })
    })
})

test.describe('T1500 the recording', () => {
    test.skip(process.platform !== 'darwin', 'the helper is macOS only')
    let dir = ''
    let clock = T0
    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-res543-'))
        clock = T0
    })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    /** The real service on `dir`, fed ticks by hand: its helper is a program that says nothing. A second one is CLI Manager started again. */
    function recorder(sessions: () => Map<number, TallySession>, known: string[] = []): ResourceHistory {
        const silent = path.join(dir, 'silent.sh')
        fs.writeFileSync(silent, '#!/bin/sh\nexec cat >/dev/null\n', { mode: 0o755 })
        const history = new ResourceHistory({
            dir: path.join(dir, 'history'), helperPath: silent, enabled: () => true, macName: () => 'Test Mac', sessions, knownAtStart: () => known,
            reportsDir: path.join(dir, 'none'), bootedAt: () => T0 - DAY, coreTimes: () => [], now: () => clock
        })
        const take = history.take.bind(history)
        history.take = (one) => {
            clock = one.system.at
            take(one)
        }
        history.apply()
        return history
    }

    test.describe('CLI Manager started again', () => {
        const SHELL = 10
        const SERVER = 12
        const CHROME = 30
        const SERVER_MB = 1_500
        const PATHS = { [SHELL]: '/bin/zsh', [SERVER]: '/opt/homebrew/bin/node', [CHROME]: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
        const AGAIN = 100
        const LAST = AGAIN + 3 * TICKS_A_MINUTE

        /** A dev server a session started, left behind by its parent, as large as ever; the app is quit and started; who is told to have grown? */
        function afterRestart(): ReturnType<ResourceHistory['at']>['users'] {
            const shells = new Map([[SHELL, VIDEO]])
            const running = (serverParent: number, chromeMB: number): OwnProcess[] => [own(SHELL, 5, 5), own(SERVER, serverParent, SERVER_MB), own(CHROME, 1, chromeMB)]
            const before = recorder(() => shells, [VIDEO.id])
            for (let n = 0; n <= 40; n++) before.take(tick(n, running(n < 20 ? SHELL : 1, 1_000), [], n ? {} : PATHS))
            before.stop()
            const again = recorder(() => shells, [VIDEO.id])
            for (let n = AGAIN; n <= LAST; n++) again.take(tick(n, running(1, 1_100), [], n === AGAIN ? PATHS : {}))
            const { users, grewSince } = again.at(T0 + LAST * TICK)
            again.stop()
            expect(grewSince, 'compared with a minute of before the restart').toBe(T0 + TICKS_A_MINUTE * TICK)
            return users
        }

        test('a program left behind, no larger than before, is not told as growth', () => {
            const server = afterRestart().find((user) => user.name === 'node')
            // no such row (it is still the session's), «not known» and 0 are all right
            expect(server?.grewBytes ?? 0).toBeLessThanOrEqual(0)
        })

        test('keeps: a program that did grow meanwhile is', () => {
            expect(afterRestart().find((user) => user.name === 'Google Chrome')?.grewBytes).toBe(100 * MIB)
        })
    })

    test.describe('a session that ended and left a program running', () => {
        const processes = [own(20, 5, 10), own(10, 5, 5), own(12, 10, 900)]
        const leftBehind = [own(20, 5, 10), own(12, 1, 900)]

        function ended(listIsOld: boolean): ResourceHistory {
            const shells = new Map([[20, TALK], [10, VIDEO]])
            const history = recorder(() => shells, [TALK.id, VIDEO.id])
            for (let n = 0; n <= 4; n++) history.take(tick(n, processes, [], n ? {} : { 12: '/opt/homebrew/bin/node' }))
            if (!listIsOld) shells.delete(10)
            for (let n = 5; n <= 8; n++) history.take(tick(n, leftBehind))
            return history
        }

        for (const [when, listIsOld] of [['', false], [', also while the terminal host\'s list still names it', true]] as const) {
            test(`is not one of the sessions that run${when}`, () => {
                const history = ended(listIsOld)
                const { count } = history.current().sessions
                history.stop()
                expect(count).toBe(1)
            })
        }

        test('keeps: the program it left is still its own in who used the Mac', () => {
            const history = ended(false)
            const user = history.at(T0 + 8 * TICK).users.find((entry) => entry.key === VIDEO.id)
            history.stop()
            expect(user).toMatchObject({ kind: 'session', name: VIDEO.name, processes: 1, memoryBytes: 900 * MIB })
        })
    })

    test.describe('«opened»', () => {
        const LOOP_SHELL = 40
        const loop: TallySession = { id: 'loop-1a2b', name: 'Loop · Nightly check', workspace: '' }

        /** Titles of what is told of the first two minutes, with `shell` in the terminals from the second reading on. */
        function openedAt(session: TallySession, startedAt: number): string[] {
            const shells = new Map<number, TallySession>()
            const history = recorder(() => shells)
            for (let n = 0; n <= 2 * TICKS_A_MINUTE; n++) {
                if (n === 1) shells.set(LOOP_SHELL, session)
                history.take(tick(n, startedAt <= T0 + n * TICK ? [own(LOOP_SHELL, 5, 5, { start: startedAt })] : []))
            }
            const titles = history.history({ from: T0 - MINUTE, to: clock }).events.map((event) => event.title)
            history.stop()
            return titles
        }

        // the terminal host names its shells a reading late, so «there at the first reading» does not tell; when the shell began does
        test('a shell that has run for days is not opened when CLI Manager starts', () => {
            expect(openedAt(loop, T0 - 3 * DAY)).not.toContain(`${loop.name} opened`)
        })

        test('keeps: one that began while it was recorded is', () => {
            expect(openedAt(VIDEO, T0 + TICK - 2_000)).toContain(`${VIDEO.name} opened`)
        })
    })
})

test.describe('T1500 the names of terminals that are no session here', () => {
    const PID = 40

    /** What the shell is called once the terminal host has answered, a minute later. */
    async function nameOf(id: string, told: string, stored: Array<{ id: string; name: string }>): Promise<string | undefined> {
        let now = T0
        const sessions = new SessionsByPid({
            shells: () => new Map([[PID, id]]),
            hosted: async () => [{ id, pid: PID, name: told }],
            workspaces: () => [{ id: 'w', name: 'cli', path: '/nowhere', sessions: stored }] as never,
            now: () => now
        })
        sessions.read()
        await Promise.resolve()
        await Promise.resolve()
        now += MINUTE
        sessions.read()
        await Promise.resolve()
        await Promise.resolve()
        return sessions.read().get(PID)?.name
    }

    test('a loop has the name the terminal host tells, not its id', async () => {
        expect(await nameOf('loop-1a2b', 'Loop · Nightly check', [])).toBe('Loop · Nightly check')
    })

    test('a loop has its own name also with no terminal host, and is no reason to read the saved list on every tick', () => {
        let reads = 0
        const sessions = new SessionsByPid({
            shells: () => new Map([[PID, 'loop-1a2b']]), hosted: async () => [], workspaces: () => { reads++; return [] }, now: () => T0,
            nameOf: (id) => (id === 'loop-1a2b' ? 'Loop · Nightly check' : undefined)
        })
        for (let n = 0; n < 4; n++) expect(sessions.read().get(PID)?.name).toBe('Loop · Nightly check')
        expect(reads).toBe(1)
    })

    test('keeps: a session of this app has its name here, also when the host still has an older one', async () => {
        expect(await nameOf('s-talk', 'Old name', [{ id: 's-talk', name: 'New name' }])).toBe('New name')
    })
})
