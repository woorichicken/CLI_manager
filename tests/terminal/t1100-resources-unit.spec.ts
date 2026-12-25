import { test, expect } from '@playwright/test'
import fs from 'fs'
import { createRequire } from 'module'
import os from 'os'
import path from 'path'
import { condenseSystem, condenseUsers, type SystemRow, type UserRow } from '../../src/main/resources/condense'
import { diskDrops, eventsOf, gapsOf, pointsOf, pressureSpells, type RecordingMark, type StoredEvent } from '../../src/main/resources/history'
import { HelperLines, type HelperTick, type OtherProcess, type OwnProcess } from '../../src/main/resources/helperLines'
import { memoryReportWords, readMemoryReport } from '../../src/main/resources/memoryReport'
import { programOf } from '../../src/main/resources/programNames'
import { readAtRequest, readHistoryRequest } from '../../src/main/resources/requests'
import { kept, REST_NAME, ResourceHistory, type ResourceHistoryOptions } from '../../src/main/resources/ResourceHistory'
import { ResourceLog } from '../../src/main/resources/ResourceLog'
import { SessionsByPid } from '../../src/main/resources/sessionsByPid'
import { runsOf } from '../../src/renderer/src/components/SystemMonitor/chartMath'
import { ResourceTally, type TallyRow, type TallySession } from '../../src/main/resources/ResourceTally'

/**
 * T1100 — the resource history without Electron (daddd097 · 88df2b7c, decision 0038): each process counted once, a session's
 * programs its own, peaks kept when rows are condensed, nothing drawn over a gap, and what a macOS memory report says.
 */

const T0 = 1_800_000_000_000
const TICK = 15_000
const GB = 1000 ** 3
const VIDEO: TallySession = { id: 's-video', name: 'Video render', workspace: 'brand' }
const TALK: TallySession = { id: 's-talk', name: 'Talk', workspace: 'cli' }

const own = (pid: number, ppid: number, memMB: number, cpuMs = 0, reapedMs = 0, start = T0 - 3_600_000 + pid): OwnProcess => ({ pid, ppid, start, cpuMs, reapedMs, memKB: memMB * 1024 })
const other = (pid: number, ppid: number, residentMB: number, cpuMs = 0): OtherProcess => ({ pid, ppid, cpuMs, residentKB: residentMB * 1024 })
interface TickInput { minute?: boolean; own?: OwnProcess[]; others?: OtherProcess[] | null; footprints?: HelperTick['footprints']; paths?: Record<number, string>; diskFree?: number; pressure?: number; swapUsed?: number; cpuPermille?: number }
function tick(n: number, { own: mine = [], others = null, minute = others !== null, footprints = null, paths = {}, ...system }: TickInput): HelperTick {
    const named = Object.entries(paths).map(([pid, file]) => ({ pid: Number(pid), start: mine.find((p) => p.pid === Number(pid))?.start ?? 0, path: file }))
    return {
        system: { at: T0 + n * TICK, cpuPermille: 100, memTotal: 32 * 1024 ** 3, demand: 20 * 1024 ** 3, used: 18 * 1024 ** 3, compressed: 0, swapUsed: 0, swapTotal: 0, pressure: 1, diskFree: 100 * GB, diskTotal: 1000 * GB, cores: 12, bootAt: T0 - 86_400_000, helperCpuMs: 1, ...system },
        minute, named, own: mine, others, footprints
    }
}
const byKey = (rows: TallyRow[]): Record<string, TallyRow> => Object.fromEntries(rows.map((row) => [row.key, row]))

test.describe('T1100 who a process belongs to', () => {
    const PATHS = {
        10: '/bin/zsh', 11: '/Users/x/.local/share/claude/versions/2.1.357', 12: '/opt/homebrew/bin/node', 20: '/bin/zsh', 21: '/opt/homebrew/bin/codex',
        30: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 31: '/Applications/Google Chrome.app/Contents/Frameworks/x/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper'
    }
    const shells = new Map([[10, VIDEO], [20, TALK]])
    const processes = [own(10, 5, 5), own(11, 10, 400), own(12, 11, 900), own(13, 12, 100), own(20, 5, 5), own(21, 20, 300), own(30, 1, 700), own(31, 30, 800)]

    test('every process is in exactly one row: the parts add up to the whole', () => {
        const others = [other(1, 0, 20), other(50, 12, 60), other(60, 1, 1800)]
        const result = new ResourceTally().take(tick(0, { own: processes, others, paths: { ...PATHS, 13: '/opt/homebrew/bin/node', 60: '/System/Library/x/mds_stores', 50: '/usr/bin/sudo', 1: '/sbin/launchd' } }), shells)!
        const all = [...processes.map((p) => p.memKB), ...others.map((p) => p.residentKB)]
        expect(result.rows.reduce((sum, row) => sum + row.memKB, 0)).toBe(all.reduce((a, b) => a + b, 0))
        expect(result.rows.reduce((sum, row) => sum + row.processes, 0)).toBe(all.length)
        const rows = byKey(result.rows)
        // another user's program under the session's own (sudo) is the session's
        expect(rows['session:s-video']).toMatchObject({ name: 'Video render', workspace: 'brand', processes: 5, agent: true, programs: 'node ×2, claude, sudo', known: 'at-least' })
        expect(rows['session:s-talk']).toMatchObject({ processes: 2, programs: 'codex', agent: true, known: 'exact' })
        expect(rows['app:Google Chrome']).toMatchObject({ processes: 2, memKB: 1500 * 1024 })
        expect(rows['macos:mds_stores']).toMatchObject({ known: 'at-least', memKB: 1800 * 1024 })
    })

    test('a program left behind stays with its session, also after the session ended', () => {
        const tally = new ResourceTally()
        tally.take(tick(0, { own: processes, others: [other(1, 0, 1)], paths: PATHS }), shells)
        // claude ended: node's parent is launchd now
        const orphaned = processes.filter((p) => p.pid !== 11).map((p) => (p.pid === 12 ? { ...p, ppid: 1 } : p))
        const second = byKey(tally.take(tick(4, { own: orphaned, others: [other(1, 0, 1)] }), shells)!.rows)
        expect(second['session:s-video'].processes).toBe(3)
        const closed = orphaned.filter((p) => p.pid !== 10)
        const third = byKey(tally.take(tick(8, { own: closed, others: [other(1, 0, 1)] }), new Map([[20, TALK]]))!.rows)
        expect(third['session:s-video']).toMatchObject({ name: 'Video render', processes: 2, memKB: 1000 * 1024 })
        // the pid is another program now (it started later): not the session's
        const reused = [...closed.filter((p) => p.pid !== 12), { ...own(12, 1, 70), start: T0 + 1 }]
        const fourth = byKey(tally.take(tick(12, { own: reused, others: [other(1, 0, 1)], paths: { 12: '/opt/homebrew/bin/python3' } }), new Map([[20, TALK]]))!.rows)
        expect(fourth['program:python3'].memKB).toBe(70 * 1024)
        expect(fourth['session:s-video'].processes).toBe(1)
    })

    test('another user\'s memory: at least what is in RAM, exact once top told', () => {
        const tally = new ResourceTally()
        const paths = { 60: '/System/Library/x/mds_stores' }
        expect(tally.take(tick(0, { others: [other(60, 1, 1800)], paths }), new Map())!.rows[0]).toMatchObject({ memKB: 1800 * 1024, known: 'at-least' })
        expect(tally.take(tick(4, { others: [other(60, 1, 1800)], footprints: [{ pid: 60, memKB: 7600 * 1024 }] }), new Map())!.rows[0]).toMatchObject({ memKB: 7600 * 1024, known: 'exact' })
        // carried until top looks again
        expect(tally.take(tick(8, { others: [other(60, 1, 1500)] }), new Map())!.rows[0]).toMatchObject({ memKB: 7600 * 1024, known: 'recent' })
        // more in RAM than top said: only that much is sure
        expect(tally.take(tick(12, { others: [other(60, 1, 9_000)] }), new Map())!.rows[0]).toMatchObject({ memKB: 9_000 * 1024, known: 'at-least' })
    })

    test('program names: the app, not its helper; no path and no version number', () => {
        const cases: Array<[string, ReturnType<typeof programOf>]> = [
            [PATHS[31], { kind: 'app', name: 'Google Chrome' }],
            [PATHS[11], { kind: 'program', name: 'claude' }],
            ['/Users/x/.local/share/claude/versions/bundles/2.1.357@72/claude.app/Contents/MacOS/claude', { kind: 'program', name: 'claude' }],
            ['/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', { kind: 'macos', name: 'Finder' }],
            ['/System/Applications/Notes.app/Contents/MacOS/Notes', { kind: 'app', name: 'Notes' }],
            ['/usr/local/bin/thing', { kind: 'program', name: 'thing' }]
        ]
        for (const [file, program] of cases) expect(programOf(file), file).toEqual(program)
    })
})

test.describe('T1100 CPU', () => {
    const shells = new Map([[10, VIDEO]])
    const percent = (ms: number, ticks: number): number => (ms / (ticks * TICK)) * 100
    const minute = (tally: ResourceTally, from: number, list: OwnProcess[][]): TallyRow => {
        let last: TallyRow[] = []
        list.forEach((mine, i) => { last = tally.take(tick(from + i, { own: mine, others: i === list.length - 1 ? [other(1, 0, 1)] : null }), shells)?.rows ?? last })
        return byKey(last)['session:s-video']
    }
    const born = (n: number): number => T0 + n * TICK - 5_000

    test('programs that came and went between two looks are counted, those seen before are not counted again', () => {
        const tally = new ResourceTally()
        tally.take(tick(0, { own: [own(10, 5, 5, 100)], others: [other(1, 0, 1)] }), shells)
        const child = { ...own(11, 10, 50, 4_000), start: born(1) }
        const row = minute(tally, 1, [
            [own(10, 5, 5, 100), child],
            // the child used 2 s more and ended; the shell also waited for one nobody saw, 3 s
            [own(10, 5, 5, 200, 4_000 + 2_000 + 3_000)],
            [own(10, 5, 5, 200, 9_000)],
            [own(10, 5, 5, 200, 9_000)]
        ])
        const used = 4_000 + 100 + 2_000 + 3_000
        expect(row.cpu).toBeCloseTo(percent(used, 4), 5)
        expect(row.cpuPeak).toBeCloseTo(percent(100 + 5_000, 1), 5)
    })

    test('the parent waits a tick later: still once', () => {
        const tally = new ResourceTally()
        tally.take(tick(0, { own: [own(10, 5, 5, 0)], others: [other(1, 0, 1)] }), shells)
        const row = minute(tally, 1, [
            [own(10, 5, 5, 0), { ...own(11, 10, 50, 6_000), start: born(1) }],
            [own(10, 5, 5, 0)],
            [own(10, 5, 5, 0, 6_500)],
            [own(10, 5, 5, 0, 6_500)]
        ])
        expect(row.cpu).toBeCloseTo(percent(6_500, 4), 5)
    })

    test('one that ended before its minute did is in it, and is not running', () => {
        const tally = new ResourceTally()
        tally.take(tick(0, { own: [own(10, 5, 5)], others: [other(1, 0, 1)] }), shells)
        const short = { ...own(90, 1, 3_000, 9_000), start: born(1) }
        tally.take(tick(1, { own: [own(10, 5, 5), short], paths: { 90: '/opt/homebrew/bin/ffmpeg' } }), shells)
        tally.take(tick(2, { own: [own(10, 5, 5), { ...short, cpuMs: 20_000 }] }), shells)
        const ended = byKey(tally.take(tick(4, { own: [own(10, 5, 5)], others: [other(1, 0, 1)] }), shells)!.rows)['program:ffmpeg']
        expect(ended).toMatchObject({ processes: 0, memKB: 0, memPeakKB: 3_000 * 1024 })
        expect(ended.cpu).toBeCloseTo(percent(20_000, 4), 5)
        expect(byKey(tally.take(tick(8, { own: [own(10, 5, 5)], others: [other(1, 0, 1)] }), shells)!.rows)['program:ffmpeg']).toBeUndefined()
    })

    test('a minute in which ps gave nothing still ends; the others are «not measured», then caught up', () => {
        const tally = new ResourceTally()
        const paths = { 60: '/usr/libexec/logd' }
        tally.take(tick(0, { own: [own(10, 5, 5, 0)], others: [other(60, 1, 80, 1_000)], paths }), shells)
        const failed = byKey(tally.take(tick(4, { own: [own(10, 5, 5, 600)], minute: true }), shells)!.rows)
        expect(failed['macos:logd']).toMatchObject({ cpu: null, known: 'at-least', processes: 1 })
        expect(failed['session:s-video'].cpu).toBeCloseTo(percent(600, 4), 5)
        expect(byKey(tally.take(tick(8, { own: [own(10, 5, 5, 600)], others: [other(60, 1, 80, 4_000)] }), shells)!.rows)['macos:logd'].cpu).toBeGreaterThan(0)
    })

    test('the first minute has nothing to compare with, and a pause starts over', () => {
        const tally = new ResourceTally()
        expect(tally.take(tick(0, { own: [own(10, 5, 5, 999_999)], others: [other(1, 0, 1)] }), shells)!.rows[0].cpu).toBeNull()
        tally.pause()
        expect(tally.take(tick(400, { own: [own(10, 5, 5, 1_999_999)], others: [other(1, 0, 1)] }), shells)!.rows[0].cpu).toBeNull()
    })
})

const sys = (n: number, more: Partial<SystemRow> = {}): SystemRow => ({ at: T0 + n * 60_000, ms: 60_000, cpu: 10, cpuPeak: 12, demand: 10, compressed: 0, swap: 0, swapPeak: 0, pressure: 1, diskFree: 500 * GB, memTotal: 32 * 1024 ** 3, diskTotal: 1000 * GB, ...more })
const user = (who: number, more: Partial<UserRow> = {}): UserRow => ({ who, programs: 0, processes: 1, cpu: 100, cpuPeak: 200, memMB: 100, memPeakMB: 120, known: 'exact', ...more })

test.describe('T1100 condensed rows', () => {
    test('averages are averages, the highest stays, the least free disk stays', () => {
        const rows = [sys(1, { cpu: 10, cpuPeak: 15, swap: 100, swapPeak: 130 }), sys(2, { cpu: 90, cpuPeak: 99, swap: 700, swapPeak: 900, pressure: 4, diskFree: 3 * GB }), sys(3, { cpu: 20, cpuPeak: 25 })]
        const one = condenseSystem(rows)
        expect(one).toMatchObject({ at: rows[2].at, ms: 180_000, cpuPeak: Math.max(...rows.map((r) => r.cpuPeak)), swapPeak: 900, pressure: 4, diskFree: 3 * GB })
        expect(one.cpu).toBeCloseTo(rows.reduce((sum, r) => sum + r.cpu, 0) / rows.length, 9)
        // condensing in steps keeps the same peak
        expect(condenseSystem([condenseSystem(rows.slice(0, 2)), rows[2]]).cpuPeak).toBe(one.cpuPeak)
    })

    test('someone there for one minute of five is still there, with that minute\'s peak', () => {
        const stretches = [1, 2, 3, 4, 5].map((n) => ({ ms: 60_000, users: n === 3 ? [user(1), user(2, { cpu: 2_000, cpuPeak: 3_000, memMB: 9_000, memPeakMB: 9_500 })] : [user(1, { cpu: n === 1 ? null : 100 })] }))
        const users = condenseUsers(stretches)
        expect(users.find((u) => u.who === 2)).toMatchObject({ cpu: Math.round((2_000 * 60_000) / 300_000), cpuPeak: 3_000, memPeakMB: 9_500 })
        expect(users.find((u) => u.who === 1)?.cpuPeak).toBe(200)
    })

    test('small programs become one line, sessions never', () => {
        const row = (kind: TallyRow['kind'], key: string, memMB: number, cpu: number): TallyRow => ({ kind, key, name: key, workspace: '', programs: '', agent: false, processes: 1, cpu, cpuPeak: cpu, memKB: memMB * 1024, memPeakKB: memMB * 1024, known: 'exact' })
        const rows = [row('session', 'session:s1', 1, 0), row('app', 'app:Big', 600, 0), row('macos', 'macos:busy', 3, 80), row('macos', 'macos:a', 10, 0.5), row('macos', 'macos:b', 20, 0.25)]
        const written = kept(rows)
        expect(written.map((r) => r.kind)).toEqual(['session', 'app', 'macos', 'rest'])
        expect(written.at(-1)).toMatchObject({ name: REST_NAME, processes: 2, memMB: 30, cpu: Math.round(0.75 * 10) })
    })
})

test.describe('T1100 history', () => {
    test('nothing is drawn where nothing was recorded', () => {
        const rows = [sys(1), sys(2), sys(3), sys(10), sys(11)]
        const from = T0
        const to = T0 + 11 * 60_000
        const points = pointsOf(rows, from, to, 60_000)
        expect(points.map((p) => p.cpuPercent !== null)).toEqual(Array.from({ length: 11 }, (_, i) => rows.some((r) => r.at === T0 + (i + 1) * 60_000)))
        for (const p of points) expect(p.diskFreeBytes === null).toBe(p.cpuPercent === null)
        expect(gapsOf(rows, from, to, [], T0)).toEqual([{ from: T0 + 3 * 60_000, to: T0 + 9 * 60_000, why: 'asleep-or-paused' }])
        expect(gapsOf(rows, from, to, [{ at: T0 + 9 * 60_000 - 1_000, kind: 'started', afterRestart: false }], T0)[0].why).toBe('app-closed')
        expect(gapsOf(rows, T0 - 3_600_000, to, [], T0)[0]).toEqual({ from: T0 - 3_600_000, to: T0, why: 'before-first-record' })
    })

    test('an empty stretch says who stopped the recording, also when only a part of it is asked for', () => {
        const rows = [sys(1), sys(2), sys(3), sys(60), sys(61)]
        const at = (minute: number): number => T0 + minute * 60_000
        const why = (marks: RecordingMark[], from = at(0), to = at(61)): string => gapsOf(rows.filter((r) => r.at > from && r.at - r.ms < to), from, to, marks, T0)[0].why
        const off: RecordingMark = { at: at(3) + 15_000, kind: 'stopped', why: 'off' }
        const on: RecordingMark = { at: at(59), kind: 'resumed', after: 'off' }
        expect(why([off, on])).toBe('recording-off')
        expect(why([off, on], at(20), at(40))).toBe('recording-off')
        expect(why([{ ...off, why: 'failed' }, { ...on, after: 'failed' }])).toBe('recorder-failed')
        // off since the app started: only the switching on is known
        expect(why([on])).toBe('recording-off')
        // CLI Manager quit while recording, and what was switched off and on before and after is not this stretch's
        const start: RecordingMark = { at: at(59), kind: 'started', afterRestart: false }
        expect(why([{ at: at(0), kind: 'stopped', why: 'off' }, { at: at(1), kind: 'resumed', after: 'off' }, start, { at: at(61) + 5_000, kind: 'stopped', why: 'off' }])).toBe('app-closed')
        // asleep, then switched off a moment after waking
        expect(why([{ at: at(59) + 20_000, kind: 'stopped', why: 'off' }, { at: at(59) + 40_000, kind: 'resumed', after: 'off' }])).toBe('asleep-or-paused')
    })

    test('a point that stands for many rows keeps the peak; ticks that drift leave no hole', () => {
        const rows = Array.from({ length: 60 }, (_, i) => sys(i + 1, { at: T0 + (i + 1) * 60_000 + (i % 7) * 400, cpuPeak: i === 33 ? 97 : 12 }))
        const points = pointsOf(rows, T0, T0 + 3_600_000, 600_000)
        expect(points).toHaveLength(6)
        expect(Math.max(...points.map((p) => p.cpuPeakPercent!))).toBe(97)
        // …and says when inside it that was
        const busy = points.find((p) => p.cpuPeakPercent === 97)!
        expect(busy.busiestAt).toBeGreaterThan(rows[33].at - rows[33].ms)
        expect(busy.busiestAt).toBeLessThanOrEqual(rows[33].at)
        for (const [i, p] of points.entries()) expect(Math.floor((p.busiestAt! - T0) / 600_000)).toBe(i)
        expect(pointsOf(rows, T0, T0 + 3_600_000, 60_000).every((p) => p.cpuPercent !== null)).toBe(true)
        expect(gapsOf(rows, T0, T0 + 3_600_000, [], T0)).toEqual([])
    })

    test('sessions opened together are one line; a drop of disk and a spell of pressure are one each', () => {
        const opened = Array.from({ length: 14 }, (_, i): StoredEvent => ({ at: T0 + i * 20_000, kind: 'opened', name: `s${i}` }))
        const alone: StoredEvent = { at: T0 + 3_600_000, kind: 'opened', name: 'Alone' }
        const events = eventsOf([], [...opened, alone], T0)
        expect(events.map((e) => e.title)).toEqual(['Alone opened', '14 sessions opened within 5 min'])
        const falling = Array.from({ length: 120 }, (_, i) => sys(i, { diskFree: (i < 20 ? 43 : i < 80 ? 43 - ((i - 20) * 16) / 60 : 27) * GB }))
        const drops = diskDrops(falling)
        expect(drops).toHaveLength(1)
        expect(drops[0].detail).toMatch(/^Free disk 43\.0 GB → 27\.\d GB in/)
        expect(diskDrops(falling.map((row) => ({ ...row, diskFree: 43 * GB + (row.at % 3) * 1e8 })))).toEqual([])
        const spell = pressureSpells([sys(1), sys(2, { pressure: 2 }), sys(3), sys(4, { pressure: 4, swapPeak: 3 * 1024 ** 3 }), sys(30, { pressure: 2 }), sys(31)], T0 + 31 * 60_000)
        expect(spell.map((e) => [e.title, e.at])).toEqual([['Memory ran out', T0 + 60_000], ['Memory ran short', T0 + 29 * 60_000]])
        expect(spell[0].detail).toContain('3.0 GB')
        const going = [sys(1), sys(2, { pressure: 2 })]
        expect(pressureSpells(going, T0 + 150_000)[0].detail).toContain('so far')
        expect(pressureSpells(going, T0 + 3_600_000)[0].detail, 'a stretch that ended an hour ago').not.toContain('so far')
    })
})

test('T1100 a line is broken at a gap shorter than a point', () => {
    const rows = [...Array.from({ length: 30 }, (_, i) => sys(i + 1)), ...Array.from({ length: 27 }, (_, i) => sys(i + 34))]
    const history = { points: pointsOf(rows, T0, T0 + 3_600_000, 360_000), gaps: gapsOf(rows, T0, T0 + 3_600_000, [], T0), stepMs: 360_000 }
    expect(history.points.every((p) => p.cpuPercent !== null)).toBe(true)
    expect(history.gaps).toHaveLength(1)
    const runs = runsOf(history, (p) => p.cpuPercent)
    expect(runs.length).toBeGreaterThan(1)
    expect(runs.flat()).toHaveLength(history.points.length)
    expect(runsOf({ ...history, gaps: [] }, (p) => p.cpuPercent)).toHaveLength(1)
})

test.describe('T1100 macOS memory reports', () => {
    const report = (processes: unknown[], date = '2026-12-23 20:48:36.31 +0900'): string => `{"bug_type":"298"}\n${JSON.stringify({ date, processes })}`
    const FILE = 'JetsamEvent-2026-12-23-204836.ips'

    test('one program over its own limit is not the Mac running out', () => {
        const own = readMemoryReport(FILE, report([{ name: 'launchd' }, { name: 'knowledgeconstructiond', reason: 'per-process-limit' }]))!
        expect(own).toEqual({ at: Date.parse('2026-12-23T20:48:36+09:00'), verdict: 'own-limit', ended: ['knowledgeconstructiond'] })
        expect(memoryReportWords(own)).toEqual({ title: 'macOS ended knowledgeconstructiond', detail: 'It passed the memory limit macOS sets for that one program — the Mac itself was not out of memory' })
        const [event] = eventsOf([], [{ kind: 'report', ...own }], T0)
        expect(event.severe).toBe(false)
    })

    test('a shortage is; an unread or odd report says neither', () => {
        const short = readMemoryReport(FILE, report([{ name: 'a', reason: 'vm-compressor-space-shortage' }, { name: 'b', reason: 'per-process-limit' }]))!
        expect(short.verdict).toBe('mac-short')
        expect(eventsOf([], [{ kind: 'report', ...short }], T0)[0]).toMatchObject({ severe: true, title: 'macOS ran out of memory' })
        for (const text of [null, 'not json', report([]), report([{ name: 'x', reason: 'something-new' }])]) expect(readMemoryReport(FILE, text)?.verdict).toBe('unknown')
        expect(readMemoryReport(FILE, null)?.at).toBe(new Date(2026, 11, 23, 20, 48, 36).getTime())
        expect(readMemoryReport('Other.ips', null)).toBeNull()
    })

    test('the real report on this Mac, when there is one', () => {
        const dir = '/Library/Logs/DiagnosticReports'
        const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('JetsamEvent-')) : []
        test.skip(!files.length, 'no JetsamEvent here')
        const read = files.map((f) => readMemoryReport(f, fs.readFileSync(path.join(dir, f), 'utf8'))!)
        for (const one of read) expect(one.ended.length).toBeGreaterThan(0)
    })
})

test.describe('T1100 the log on disk', () => {
    let dir = ''
    test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1100-')) })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
    const DAY = 86_400_000
    const minuteOf = (log: ResourceLog, at: number, more: Partial<SystemRow> = {}, memMB = 100): void =>
        log.addMinute({ ...sys(0), at, ...more }, [{ kind: 'session', key: 's1', name: 'One', workspace: 'w', words: 'claude', processes: 2, cpu: 10, cpuPeak: 20, memMB, memPeakMB: memMB, known: 'exact' }])

    test('0600 in a 0700 folder, the files beside it too', () => {
        const log = new ResourceLog(path.join(dir, 'history'))
        log.open()
        minuteOf(log, T0)
        const mode = (file: string): number => fs.statSync(file).mode & 0o777
        expect(mode(path.join(dir, 'history'))).toBe(0o700)
        for (const file of fs.readdirSync(path.join(dir, 'history'))) expect(mode(path.join(dir, 'history', file)), file).toBe(0o600)
        log.close()
    })

    test('a day later the minutes are five-minute rows with the same peaks; a week later they are gone', () => {
        const log = new ResourceLog(dir)
        log.open()
        const start = Math.ceil(T0 / 300_000) * 300_000
        for (let i = 1; i <= 60; i++) minuteOf(log, start + i * 60_000, { cpuPeak: i === 17 ? 98 : 5 }, i === 17 ? 9_000 : 100)
        log.addEvent('e', { at: start, kind: 'opened', name: 'One' })
        const peak = (rows: SystemRow[]): number => Math.max(...rows.map((r) => r.cpuPeak))
        log.tidy(start + DAY / 2)
        expect(log.system(start, start + 3_600_000)).toHaveLength(60)
        log.tidy(start + DAY + 7_200_000)
        const condensed = log.system(start, start + 3_600_000)
        expect(condensed).toHaveLength(12)
        expect(condensed.reduce((sum, r) => sum + r.ms, 0)).toBe(3_600_000)
        expect(peak(condensed)).toBe(98)
        expect(log.usersAt(start + 17 * 60_000, 0)!.users[0]).toMatchObject({ name: 'One', words: 'claude', memPeakMB: 9_000 })
        log.tidy(start + DAY + 10_800_000)
        expect(log.system(start, start + 3_600_000), 'condensing again changes nothing').toEqual(condensed)
        log.tidy(start + 8 * DAY)
        expect(log.since()).toBeNull()
        expect(log.events(0, T0 * 2)).toEqual([])
        log.close()
    })

    test('a session renamed within five minutes stays one, by its last name, a day later', () => {
        const log = new ResourceLog(dir)
        log.open()
        const start = Math.ceil(T0 / 300_000) * 300_000
        const minute = (i: number, name: string, workspace: string, cpu: number, memMB: number): void =>
            log.addMinute({ ...sys(0), at: start + i * 60_000 }, [{ kind: 'session', key: 's1', name, workspace, words: 'claude', processes: 2, cpu, cpuPeak: cpu, memMB, memPeakMB: memMB, known: 'exact' }])
        for (const i of [1, 2]) minute(i, 'New session', 'brand', 100, 900)
        for (const i of [3, 4]) minute(i, 'Video render', 'brand', 200, 700)
        minute(5, 'Video render', 'cli', 300, 800)
        log.tidy(start + DAY + 7_200_000)
        const { users, ms } = log.usersAt(start + 180_000, 0)!
        expect(ms).toBe(300_000)
        expect(users).toHaveLength(1)
        expect(users[0]).toMatchObject({ key: 's1', name: 'Video render', workspace: 'cli', memMB: 800, memPeakMB: 900, cpu: (2 * 100 + 2 * 200 + 300) / 5, cpuPeak: 300 })
        log.close()
    })

    test('minutes with a hole between them are not made one', () => {
        const log = new ResourceLog(dir)
        log.open()
        const start = Math.ceil(T0 / 300_000) * 300_000
        for (const i of [1, 2, 5]) minuteOf(log, start + i * 60_000)
        log.tidy(start + DAY + 7_200_000)
        expect(log.system(start, start + 300_000).map((r) => [r.at - start, r.ms])).toEqual([[120_000, 120_000], [300_000, 60_000]])
        expect(log.usersAt(start + 210_000, 0)).toBeNull()
        log.close()
    })

    test('a locked file is whole: it is left alone and nothing is put aside', () => {
        const log = new ResourceLog(dir)
        log.open()
        minuteOf(log, T0)
        log.close()
        const { DatabaseSync } = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite')
        const holder = new DatabaseSync(path.join(dir, 'history.sqlite'))
        holder.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE')
        expect(() => new ResourceLog(dir).open()).toThrow(/locked/)
        holder.exec('COMMIT')
        holder.close()
        expect(fs.readdirSync(dir).filter((f) => f.includes('damaged'))).toEqual([])
        log.open()
        expect(log.lastAt()).toBe(T0)
        log.close()
    })

    test('it never grows past its limit: the oldest go first', () => {
        const limit = 1024 * 1024
        const log = new ResourceLog(dir, limit)
        log.open()
        const names = Array.from({ length: 80 }, (_, i) => `program ${i}`)
        const now = T0 + 600 * 60_000
        for (let i = 1; i <= 600; i++) log.addMinute({ ...sys(i) }, names.map((name) => ({ kind: 'app', key: name, name, workspace: '', words: '', processes: 3, cpu: 123, cpuPeak: 456, memMB: 1_000 + i, memPeakMB: 2_000 + i, known: 'exact' })))
        expect(log.usedBytes()).toBeGreaterThan(limit)
        log.tidy(now)
        expect(log.usedBytes()).toBeLessThanOrEqual(limit)
        expect(log.lastAt()).toBe(sys(600).at)
        expect(log.since()!).toBeGreaterThan(T0)
        log.close()
    })

    test('a damaged file is kept aside and a new one begins', () => {
        fs.writeFileSync(path.join(dir, 'history.sqlite'), 'this is no database, '.repeat(500))
        const log = new ResourceLog(dir)
        log.open()
        minuteOf(log, T0)
        expect(log.lastAt()).toBe(T0)
        expect(fs.readdirSync(dir).some((f) => f.startsWith('history.damaged-'))).toBe(true)
        log.close()
    })
})

test.describe('T1100 the recording', () => {
    let dir = ''
    test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1100-')) })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    /** The service's clock: the last reading fed, or what a test sets. */
    let clock = T0
    test.beforeEach(() => { clock = T0 })

    /** The real service, fed ticks by hand (its helper is a program that says nothing). */
    function recorder(sessions: () => Map<number, TallySession>, known: string[] = [], more: Partial<ResourceHistoryOptions> = {}): ResourceHistory {
        const silent = path.join(dir, 'silent.sh')
        fs.writeFileSync(silent, '#!/bin/sh\nexec cat >/dev/null\n', { mode: 0o755 })
        const history = new ResourceHistory({
            dir: path.join(dir, 'history'), helperPath: silent, enabled: () => true, macName: () => 'Test Mac', sessions, knownAtStart: () => known,
            reportsDir: path.join(dir, 'none'), now: () => clock, ...more
        })
        const take = history.take.bind(history)
        history.take = (one) => {
            clock = one.system.at
            take(one)
        }
        history.apply()
        return history
    }
    test.skip(process.platform !== 'darwin', 'the helper is macOS only')

    test('who grew in the hour before comes first, an ended session keeps its name, sessions known at start are not «opened»', () => {
        const shells = new Map([[20, TALK]])
        const history = recorder(() => shells, ['s-talk'])
        const chrome = { 30: '/Applications/Google Chrome.app/x' }
        const run = (n: number, mine: OwnProcess[], paths = {}): void => history.take(tick(n, { own: mine, others: n % 4 === 0 ? [other(1, 0, 1)] : null, paths }))
        for (let n = 0; n <= 80; n++) run(n, [own(20, 5, 10), own(30, 1, 10_000)], n === 0 ? chrome : {})
        shells.set(10, VIDEO)
        for (let n = 81; n <= 160; n++) run(n, [own(20, 5, 10), own(30, 1, 10_100), own(10, 5, 5, 0, 0, T0 + 81 * TICK - 1_000), own(12, 10, 40 * (n - 80))], n === 81 ? { 10: '/bin/zsh', 12: '/opt/homebrew/bin/node' } : {})
        shells.delete(10)
        for (let n = 161; n <= 172; n++) run(n, [own(20, 5, 10), own(30, 1, 10_100)])

        const during = history.at(T0 + 158 * TICK)
        expect(during.at).toBe(T0 + 160 * TICK)
        expect(during.users.slice(0, 2).map((u) => u.name)).toEqual(['Video render', 'Google Chrome'])
        expect(during.users[0]).toMatchObject({ kind: 'session', programs: 'node', workspace: 'brand', memoryKnown: 'exact', grewBytes: (5 + 40 * 80) * 1024 ** 2 })
        expect(during.users[1].grewBytes).toBe(100 * 1024 ** 2)
        // recorded for less than an hour: it says since when
        expect(during.grewSince).toBe(T0 + 4 * TICK)
        const view = history.history({ from: T0 - 60_000, to: T0 + 172 * TICK })
        expect(view.events.map((e) => e.title)).toEqual(['Video render ended', 'Video render opened', 'CLI Manager started'])
        expect(history.at(T0 - 3_600_000)).toMatchObject({ at: null, users: [] })
        expect(history.current()).toMatchObject({ mac: 'Test Mac', status: 'ok', recording: { state: 'on' }, sessions: { count: 1 } })
        history.stop()
        expect(history.at(T0 + 158 * TICK).users[0].name, 'still answered with the recording off').toBe('Video render')
    })

    test('switched off from the start: asked, it answers nothing and makes no file', () => {
        const history = new ResourceHistory({ dir: path.join(dir, 'off'), helperPath: null, enabled: () => false, macName: () => 'Test Mac', sessions: () => new Map(), knownAtStart: () => [] })
        history.apply()
        expect(history.current()).toMatchObject({ now: null, status: 'ok', recording: { state: 'off', since: null } })
        expect(history.history({ from: T0, to: T0 + 3_600_000 }).points.every((p) => p.cpuPercent === null)).toBe(true)
        expect(history.at(T0).at).toBeNull()
        expect(fs.existsSync(path.join(dir, 'off'))).toBe(false)
    })

    test('a week old goes also while recording is off; the sizes of then are told', () => {
        const history = recorder(() => new Map())
        for (let n = 0; n <= 8; n++) history.take(tick(n, { own: [own(20, 5, 10)], others: n % 4 === 0 ? [other(1, 0, 1)] : null }))
        history.stop()
        const later = (days: number): ResourceHistory => {
            const off = new ResourceHistory({ dir: path.join(dir, 'history'), helperPath: null, enabled: () => false, macName: () => 'Test Mac', sessions: () => new Map(), knownAtStart: () => [], now: () => T0 + days * 86_400_000 })
            off.apply()
            off.stop()
            return off
        }
        expect(later(6).at(T0 + 8 * TICK).totals).toMatchObject({ memory: { totalBytes: 32 * 1024 ** 3 }, disk: { totalBytes: 1000 * GB } })
        expect(later(9).at(T0 + 8 * TICK).at).toBeNull()
    })

    test('asleep in between: a hole, and no CPU made up for it', () => {
        const history = recorder(() => new Map([[20, TALK]]))
        for (const n of [0, 1, 2, 3, 4, 100, 101, 102, 103, 104]) history.take(tick(n, { own: [own(20, 5, 10, n * 1_000)], others: n % 4 === 0 ? [other(1, 0, 1)] : null }))
        const view = history.history({ from: T0, to: T0 + 104 * TICK, points: 26 })
        expect(view.points.map((p) => p.cpuPercent !== null)).toEqual(Array.from({ length: 26 }, (_, i) => i === 0 || i === 25))
        expect(view.gaps).toHaveLength(1)
        expect(history.at(T0 + 104 * TICK).users.find((u) => u.key === 's-talk')!.cpuPercent).toBeCloseTo((4_000 / (4 * TICK)) * 100, 0)
        expect(history.at(T0 + 50 * TICK).at).toBeNull()
        history.stop()
    })

    const feed = (history: ResourceHistory, from: number, to: number): void => {
        for (let n = from; n <= to; n++) history.take(tick(n, { own: [own(20, 5, 10)], others: n % 4 === 0 ? [other(1, 0, 1)] : null }))
    }

    test('switched off and on with CLI Manager open: it says so, and never that the app was closed', () => {
        let on = true
        const history = recorder(() => new Map(), [], { enabled: () => on })
        feed(history, 0, 8)
        on = false
        history.apply()
        const stretch = { from: T0, to: T0 + 100 * TICK }
        clock = T0 + 90 * TICK
        expect(history.history({ from: T0 + 40 * TICK, to: T0 + 80 * TICK }).gaps.map((g) => g.why), 'while it is off').toEqual(['recording-off'])
        on = true
        history.apply()
        feed(history, 92, 100)
        const view = history.history(stretch)
        expect(view.gaps.map((g) => g.why)).toEqual(['recording-off'])
        expect(view.events.map((e) => [e.kind, e.at])).toEqual([['recording-resumed', T0 + 90 * TICK], ['recording-stopped', T0 + 8 * TICK], ['app-started', T0]])
        history.stop()
    })

    test('a helper that keeps ending: its last numbers are not «now», what is a week old still goes, and it is tried again later', async () => {
        const { setTimeout: realTimeout } = globalThis
        const later: Array<{ ms: number; run: () => void }> = []
        const LONG_MS = 60_000
        globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: unknown[]) => {
            if (ms >= LONG_MS) later.push({ ms, run })
            return realTimeout(run, ms === 10_000 ? 1 : ms, ...rest)
        }) as unknown as typeof setTimeout
        try {
            const helper = path.join(dir, 'helper.sh')
            const counted = path.join(dir, 'runs')
            fs.writeFileSync(helper, `#!/bin/sh\necho run >> '${counted}'\nexit 1\n`, { mode: 0o755 })
            const history = recorder(() => new Map([[20, TALK]]), [], { helperPath: helper })
            feed(history, 0, 8)
            expect(history.current().now).not.toBeNull()
            await expect.poll(() => history.current().recording.state, { timeout: 10_000 }).toBe('failed')
            expect(fs.readFileSync(counted, 'utf8').trim().split('\n')).toHaveLength(4)
            expect.soft(history.current(), 'nothing is «now»').toMatchObject({ now: null, corePercents: null, sessions: { count: 0 } })
            expect.soft(history.at(T0 + 8 * TICK).at).toBe(T0 + 8 * TICK)

            clock = T0 + 91 * TICK
            const again = later.filter((timer) => timer.ms >= 10 * 60_000)
            expect.soft(again, 'one more try, much later').toHaveLength(1)
            fs.writeFileSync(helper, '#!/bin/sh\nexec cat >/dev/null\n', { mode: 0o755 })
            if (again.length) again[0].run()
            else history.apply()
            expect.soft(history.helperPid, 'it runs again without the app starting again').toBeDefined()
            feed(history, 92, 100)
            const view = history.history({ from: T0, to: T0 + 100 * TICK })
            expect.soft(view.gaps.map((g) => g.why)).toEqual(['recorder-failed'])
            expect.soft(view.events.map((e) => e.kind)).toEqual(['recording-resumed', 'recording-stopped', 'app-started'])
            history.stop()
        } finally {
            globalThis.setTimeout = realTimeout
        }
    })

    test('given up for good: the hourly tidying takes over', async () => {
        const { setTimeout: realTimeout, setInterval: realInterval } = globalThis
        let hourly: () => void = () => undefined
        globalThis.setTimeout = ((run: () => void, ms = 0) => realTimeout(run, ms === 10_000 ? 1 : ms)) as unknown as typeof setTimeout
        globalThis.setInterval = ((run: () => void, ms = 0) => {
            if (ms === 3_600_000) hourly = run
            return realInterval(run, ms)
        }) as unknown as typeof setInterval
        try {
            const history = recorder(() => new Map(), [], { helperPath: '/usr/bin/false' })
            feed(history, 0, 8)
            await expect.poll(() => history.current().recording.state, { timeout: 10_000 }).toBe('failed')
            clock = T0 + 30 * 86_400_000
            hourly()
            expect(history.at(T0 + 8 * TICK).at).toBeNull()
            expect(history.current().recording.since).toBeNull()
            history.stop()
        } finally {
            globalThis.setTimeout = realTimeout
            globalThis.setInterval = realInterval
        }
    })

    test('now is one moment: the cores and who waits are read with the CPU, on every tick', () => {
        const asked: string[][] = []
        let waiting = 0
        let busy = 0
        const history = recorder(() => new Map([[20, TALK]]), [], {
            activity: (ids) => { asked.push([...ids]); return { working: 1 - waiting, waiting, unseen: 2 } },
            coreTimes: () => [{ user: busy, nice: 0, sys: 0, idle: 0, irq: 0 }, { user: 0, nice: 0, sys: 0, idle: busy, irq: 0 }]
        })
        feed(history, 0, 0)
        expect(history.current()).toMatchObject({ corePercents: null, sessions: { count: 1, working: 1, waiting: 0, unseen: 2 } })
        // between two minutes: what was once a minute, or only when the page opened
        waiting = 1
        busy = 100
        feed(history, 1, 1)
        expect(history.current()).toMatchObject({ now: { at: T0 + TICK }, corePercents: [100, 0], sessions: { count: 1, working: 0, waiting: 1 } })
        expect(asked).toEqual([['s-talk'], ['s-talk']])
        history.stop()
        expect(history.current()).toMatchObject({ now: null, corePercents: null, sessions: { working: 0, waiting: 0, unseen: 0 } })
    })

    test('with a nearly full disk for days, what is a week old still goes', () => {
        const history = recorder(() => new Map())
        feed(history, 0, 8)
        const week = 8 * 86_400_000 / TICK
        for (let n = week; n <= week + 8; n++) history.take(tick(n, { own: [own(20, 5, 10)], others: n % 4 === 0 ? [other(1, 0, 1)] : null, diskFree: 1 * GB }))
        expect(history.current().recording).toMatchObject({ state: 'disk-full', since: null })
        expect(history.at(T0 + 8 * TICK).at).toBeNull()
        history.stop()
    })

    test('a minute that could not be written: «failed» until one is', () => {
        const history = recorder(() => new Map())
        feed(history, 0, 4)
        const { log } = history as unknown as { log: { addMinute: (...args: unknown[]) => void } }
        const write = log.addMinute
        log.addMinute = () => { throw new Error('locked') }
        feed(history, 5, 8)
        expect(history.current().recording.state).toBe('failed')
        log.addMinute = write
        feed(history, 9, 11)
        expect(history.current().recording.state, 'nothing was written yet').toBe('failed')
        feed(history, 12, 12)
        expect(history.current().recording.state).toBe('on')
        history.stop()
    })

    test('the hourly tidying that fails does not make a written minute «failed», and is tried again an hour later', () => {
        const history = recorder(() => new Map())
        const { log } = history as unknown as { log: { tidy: (now: number) => void } }
        const tidied: number[] = []
        log.tidy = (now) => { tidied.push(now); throw new Error('database disk image is malformed') }
        const hour = 3_600_000 / TICK
        for (let n = 0; n <= hour + 8; n++) {
            feed(history, n, n)
            expect(history.current().recording.state, `reading ${n}`).toBe('on')
        }
        expect(tidied).toHaveLength(2)
        expect(tidied[1] - tidied[0]).toBeGreaterThan(3_600_000)
        const { points } = history.history({ from: T0, to: T0 + 8 * TICK })
        expect(points.every((p) => p.cpuPercent !== null)).toBe(true)
        history.stop()
    })

    test('a session just ended keeps its name while its terminal runs on for Undo', () => {
        let sessions = [{ id: 's-video', name: 'Video render' }]
        let now = T0
        const byPid = new SessionsByPid({ shells: () => new Map([[10, 's-video']]), hosted: async () => [], workspaces: () => [{ name: 'brand', sessions }] as never, now: () => now })
        expect(byPid.read().get(10)).toEqual(VIDEO)
        sessions = []
        now += 61_000
        expect(byPid.read().get(10)).toEqual(VIDEO)
        sessions = [{ id: 's-video', name: 'Video render 2' }]
        now += 61_000
        expect(byPid.read().get(10)?.name).toBe('Video render 2')
    })

    test('a session just closed is not one whose work is not known', () => {
        const asked: string[][] = []
        // the terminal host's list is up to a minute old: both shells stay in it
        const history = recorder(() => new Map([[20, TALK], [10, VIDEO]]), [], { activity: (ids) => { asked.push([...ids].sort()); return { working: 0, waiting: 0, unseen: 0 } } })
        history.take(tick(0, { own: [own(20, 5, 10), own(10, 5, 10)], others: [other(1, 0, 1)] }))
        history.take(tick(1, { own: [own(20, 5, 10)] }))
        expect(asked).toEqual([['s-talk', 's-video'], ['s-talk']])
        history.stop()
    })

    test('the Mac restarted is told once, also when no minute could be written since', () => {
        const bootedAt = (): number => T0 + 50 * TICK
        const first = recorder(() => new Map(), [], { bootedAt: () => T0 - 1 })
        for (let n = 0; n <= 8; n++) first.take(tick(n, { own: [own(20, 5, 10)], others: n % 4 === 0 ? [other(1, 0, 1)] : null }))
        first.stop()
        for (const n of [60, 80, 100]) {
            clock = T0 + n * TICK
            const again = recorder(() => new Map(), [], { bootedAt })
            again.stop()
        }
        clock = T0 + 120 * TICK
        const last = recorder(() => new Map(), [], { bootedAt })
        const titles = last.history({ from: T0, to: clock }).events.map((e) => e.title)
        expect(titles.filter((title) => title === 'The Mac restarted')).toHaveLength(1)
        expect(titles.filter((title) => title === 'CLI Manager started')).toHaveLength(4)
        last.stop()
    })

    test('a nearly full disk stops the writing, and it goes on when there is room', () => {
        const history = recorder(() => new Map())
        const run = (n: number, diskFree: number): void => history.take(tick(n, { own: [own(20, 5, 10)], others: n % 4 === 0 ? [other(1, 0, 1)] : null, diskFree }))
        for (let n = 0; n <= 8; n++) run(n, 100 * GB)
        const before = history.history({ from: T0, to: T0 + 3_600_000 }).points.filter((p) => p.cpuPercent !== null).length
        for (let n = 9; n <= 20; n++) run(n, 1 * GB)
        expect(history.current()).toMatchObject({ status: 'disk-low', recording: { state: 'disk-full' } })
        expect(history.history({ from: T0, to: T0 + 3_600_000 }).points.filter((p) => p.cpuPercent !== null)).toHaveLength(before)
        for (let n = 21; n <= 28; n++) run(n, 90 * GB)
        expect(history.current().recording.state).toBe('on')
        expect(history.history({ from: T0, to: T0 + 3_600_000 }).points.filter((p) => p.cpuPercent !== null).length).toBeGreaterThan(before)
        history.stop()
    })
})

test('T1100 what the helper prints is read, and a tool that gave nothing is «not looked at»', () => {
    const lines = new HelperLines()
    const T = ['T', T0, 288, 1, 3, 4, 5, 6, 2, 8, 9, 12, 100, 356].join('\t')
    const feed = (list: string[]): HelperTick | null => list.map((line) => lines.take(line)).find(Boolean) ?? null
    const read = feed(['N\t7\t5\t/A b/c', T, 'P\t7\t1\t5\t10\t20\t30', 'O\t8\t1\t9\t99', 'F\t8\t100', 'E\to\tf'])!
    expect(read).toMatchObject({ named: [{ pid: 7, start: 5, path: '/A b/c' }], own: [{ pid: 7, ppid: 1, start: 5, cpuMs: 10, reapedMs: 20, memKB: 30 }], others: [{ pid: 8, residentKB: 99 }], footprints: [{ pid: 8, memKB: 100 }] })
    expect(read.system).toMatchObject({ at: T0, cpuPermille: 288, pressure: 2, bootAt: 100_000 })
    expect(feed([T, 'E\to\tf'])).toMatchObject({ others: null, footprints: null, own: [] })
    expect(feed(['P\tx\ty', 'E\t-\t-'])).toBeNull()
})

test('T1100 memory in use is the RAM taken and what was moved to disk', () => {
    // read on a 32 GB MacBook on 2026-12-24: its programs held 47.5 GB by footprint, macOS another 5.5
    const GIB = 1024 ** 3
    const [total, used, compressed, swapUsed, swapTotal] = [32, 28.4, 11.6, 26.4, 27].map((gb) => Math.round(gb * GIB))
    const lines = new HelperLines()
    lines.take(['T', T0, 500, total, used, compressed, swapUsed, swapTotal, 2, 34 * GB, 995 * GB, 12, 100, 5].join('\t'))
    const { system } = lines.take('E\t-\t-')!
    expect(system).toMatchObject({ demand: used + swapUsed, used, compressed, swapUsed, pressure: 2, diskFree: 34 * GB, diskTotal: 995 * GB, cores: 12 })
    expect(system.demand / GIB).toBeGreaterThan(47.5)
    expect(system.demand / GIB).toBeLessThan(60)
})

test('T1100 what may be asked', () => {
    const now = T0
    expect(readHistoryRequest({}, now)).toEqual({ ok: true, value: { from: now - 86_400_000, to: now, points: 240 } })
    expect(readHistoryRequest({ range: '7d', points: '100' }, now)).toEqual({ ok: true, value: { from: now - 7 * 86_400_000, to: now, points: 100 } })
    expect(readAtRequest({ time: '2026-12-24T06:18:00+09:00' }, now)).toMatchObject({ ok: true, value: { time: Date.parse('2026-12-23T21:18:00Z') } })
    // the zone's «+» sent as it is: an address turns it into a space
    const asSent = Object.fromEntries(new URLSearchParams('time=2026-12-24T06:18:00+09:00'))
    expect(readAtRequest(asSent, now)).toMatchObject({ ok: true, value: { time: Date.parse('2026-12-23T21:18:00Z') } })
    expect(readAtRequest({ time: '2026-12-24 06:18:00' }, now).ok).toBe(false)
    for (const bad of [{ range: '2w' }, { from: 'yesterday' }, { from: String(now), to: String(now - 1) }, { range: '1h', from: String(now) }, { points: '0' }, { from: String(now - 30 * 86_400_000) }]) expect(readHistoryRequest(bad, now).ok, JSON.stringify(bad)).toBe(false)
    // so large that a step no longer moves it: the page and MCP send numbers too
    for (const huge of [1e18, 8.7e15, -1, 0, NaN]) expect(readAtRequest({ time: huge }, now).ok, String(huge)).toBe(false)
    expect(readHistoryRequest({ from: 1e18, to: 1e18 + 4096 }, now).ok).toBe(false)
    // no zone: another moment on another Mac
    expect(readAtRequest({ time: '2026-12-24T06:18:00' }, now).ok).toBe(false)
})
