import { test, expect } from '@playwright/test'
import { cpuUsageBetween, describeCores, parsePerfLevels, type CpuTimes } from '../../src/main/systemMonitorInfo'
import { DEFAULT_SHORTCUTS, HEADER_BUTTONS, headerButtonShown, withHeaderButton, effectiveShortcuts, type ShortcutAction } from '../../src/shared/types'

/**
 * T215 — fb-1129 units, without Electron.
 *
 * 2eef9f1a CPU: the System Monitor read `top -l 1`, one short sample that swung between runs on an idle Mac
 * (three runs here printed 45 %, 67 % and 35 % busy). It now takes two `os.cpus()` readings and `cpuUsageBetween`
 * turns the counters into the whole and per-core figures. Expected values are computed here from the same counters
 * the other way round (busy = 1 − idle share), not copied from the code.
 * ba3e72b1 AI mark: the header robot is a header button that starts hidden.
 * 5dec4dad: ⌘⇧S (searchSessions) is a free chord.
 *
 * Fails on the code before this change: the functions and the action do not exist.
 */

function counters(seed: number, cores: number): CpuTimes[] {
    let state = seed
    const next = (): number => { state = (state * 1103515245 + 12345) % 2147483648; return state }
    return Array.from({ length: cores }, () => ({ user: next() % 9000, nice: next() % 50, sys: next() % 5000, idle: next() % 20000, irq: next() % 20 }))
}
const advance = (before: CpuTimes[], seed: number): CpuTimes[] => {
    const delta = counters(seed, before.length)
    return before.map((core, index) => ({
        user: core.user + delta[index].user % 400, nice: core.nice + delta[index].nice % 3, sys: core.sys + delta[index].sys % 250,
        idle: core.idle + delta[index].idle % 900, irq: core.irq + delta[index].irq % 2
    }))
}
const sum = (times: CpuTimes): number => times.user + times.nice + times.sys + times.idle + times.irq

test.describe('T215 CPU between two readings', () => {
    test('per-core and total match busy = 1 - idle share, over random counters', () => {
        for (const [seed, cores] of [[1, 10], [7, 4], [42, 8], [99, 12]] as const) {
            const before = counters(seed, cores)
            const after = advance(before, seed + 1000)
            const usage = cpuUsageBetween(before, after)!
            expect(usage.perCore).toHaveLength(cores)
            let wholeBusy = 0
            let wholeTime = 0
            after.forEach((now, index) => {
                const elapsed = sum(now) - sum(before[index])
                const idle = now.idle - before[index].idle
                expect(usage.perCore[index]).toBeCloseTo((1 - idle / elapsed) * 100, 0)
                wholeBusy += elapsed - idle
                wholeTime += elapsed
            })
            expect(usage.total).toBeCloseTo((wholeBusy / wholeTime) * 100, 0)
            expect(usage.user + usage.sys + usage.idle).toBeGreaterThan(99.7)
            expect(usage.user + usage.sys).toBeCloseTo(usage.total, 0)
        }
    })

    test('one pegged core among idle ones shows on its own bar', () => {
        const before: CpuTimes[] = Array.from({ length: 4 }, () => ({ user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }))
        const after: CpuTimes[] = before.map((_, index) => index === 2 ? { user: 480, nice: 0, sys: 20, idle: 0, irq: 0 } : { user: 0, nice: 0, sys: 0, idle: 500, irq: 0 })
        const usage = cpuUsageBetween(before, after)!
        expect(usage.perCore).toEqual([0, 0, 100, 0])
        expect(usage.total).toBe(25)
    })

    test('unmoved counters read 0 %, counters that went backwards are not negative, a changed core count gives null', () => {
        const same = counters(3, 6)
        const idle = cpuUsageBetween(same, same)!
        expect(idle.total).toBe(0)
        expect(idle.idle).toBe(100)
        expect(idle.perCore).toEqual([0, 0, 0, 0, 0, 0])
        const back = cpuUsageBetween(advance(same, 5), same)!
        expect(back.perCore.every((value) => value >= 0 && value <= 100)).toBe(true)
        expect(cpuUsageBetween(same, same.slice(0, 5))).toBeNull()
        expect(cpuUsageBetween([], [])).toBeNull()
    })

    test('Apple Silicon core split: sysctl output → «10 cores (4 P + 6 E)»; anything else keeps the plain count', () => {
        expect(parsePerfLevels('4\n6\n')).toEqual({ performance: 4, efficiency: 6 })
        expect(describeCores(10, parsePerfLevels('4\n6\n'))).toBe('10 cores (4 P + 6 E)')
        expect(describeCores(8, parsePerfLevels('8\n0\n'))).toBe('8 cores (8 P)')
        // Intel: sysctl prints an error for the key, or one line only
        expect(parsePerfLevels('')).toBeNull()
        expect(parsePerfLevels('sysctl: unknown oid\n')).toBeNull()
        expect(parsePerfLevels('8\n')).toBeNull()
        expect(parsePerfLevels('0\n0\n')).toBeNull()
        // a split that does not add up to the logical count is not shown
        expect(describeCores(12, { performance: 4, efficiency: 6 })).toBe('12 cores')
        expect(describeCores(8, null)).toBe('8 cores')
    })
})

test.describe('T215 header AI mark and ⌘⇧S', () => {
    test('the AI mark is the one header button that starts hidden; the others still start shown', () => {
        expect(HEADER_BUTTONS.map((button) => button.id)).toContain('aiBadge')
        expect(headerButtonShown({}, 'aiBadge')).toBe(false)
        expect(headerButtonShown({ showAiBadge: true }, 'aiBadge')).toBe(true)
        // an older store that hid other buttons does not turn the mark on
        expect(headerButtonShown({ hiddenHeaderButtons: ['related'] }, 'aiBadge')).toBe(false)
        for (const button of HEADER_BUTTONS.filter((item) => item.id !== 'aiBadge')) expect(headerButtonShown({}, button.id), button.id).toBe(true)
        expect(withHeaderButton({}, 'aiBadge', true)).toEqual({ showAiBadge: true })
        expect(withHeaderButton({ showAiBadge: true }, 'aiBadge', false)).toEqual({ showAiBadge: false })
        // it keeps its own key: hiding another button does not touch it
        expect(withHeaderButton({ showAiBadge: true }, 'checklists', false).showAiBadge).toBe(true)
    })

    test('searchSessions is ⌘⇧S and no other action — default or stored — shares the chord', () => {
        const chord = (action: ShortcutAction): string => {
            const binding = DEFAULT_SHORTCUTS[action]
            return `${[...binding.modifiers].sort().join('+')}+${binding.code.toLowerCase()}`
        }
        expect(DEFAULT_SHORTCUTS.searchSessions).toMatchObject({ key: 'S', modifiers: ['mod', 'shift'], code: 's' })
        const actions = Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]
        expect(actions.filter((action) => chord(action) === chord('searchSessions'))).toEqual(['searchSessions'])
        // a person who already gave ⌘⇧S to another action keeps it: the new default gives way
        const taken = effectiveShortcuts({ toggleMemo: { key: 'S', modifiers: ['mod', 'shift'], code: 's' } })
        expect(taken.toggleMemo.code).toBe('s')
        expect(taken.searchSessions.code).toBe('')
    })
})
