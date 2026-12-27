import { expect, test } from '@playwright/test'
import { LoopLauncher } from '../../src/main/LoopLauncher'
import { LoopManager } from '../../src/main/LoopManager'

const NOW = 1_000_000
const PRINTED_BY_THE_ONE_BEFORE = 900_000

/** A loop after seven rounds whose shell exited in this run of the app. The new one reads its profile, printing nothing, until `ready`. */
function bench({ startedElsewhere = false }: { startedElsewhere?: boolean } = {}) {
    const state: Record<string, unknown> = {
        settings: {},
        loopProjects: [{ id: 'p', name: 'Digest', path: '/w', sourceWorkspaceId: 'w', createdAt: 1 }],
        loopSessions: [{ id: 's', loopProjectId: 'p', terminalId: 'term', cliToolName: 'claude', cliSessionId: 'abc', status: 'stopped', loopCount: 7, lastLoopAt: 70, startedAt: 1, statusSince: 5 }]
    }
    const store = { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } }
    let now = NOW
    let alive = false
    let printed = PRINTED_BY_THE_ONE_BEFORE
    let started = 0
    let open = (): void => {}
    let gate: Promise<void> | null = new Promise((resolve) => { open = resolve })
    const typed: string[] = []
    const take = (_id: string, data: string): boolean => alive && typed.push(data) > 0
    const loops = new LoopManager(store as never, { writeToTerminal: take } as never, { rewriteCommand: () => null } as never, () => undefined)
    const launcher = new LoopLauncher({
        loops, alive: () => alive, alone: (_id, work) => work(), foreground: async () => null, lastOutputAt: () => printed, write: (id, data) => { take(id, data); return null },
        startTerminal: async () => {
            started += 1
            alive = true
            return startedElsewhere
        },
        end: () => undefined, typePrompt: async () => null, changed: () => undefined, now: () => now, sleep: async (ms) => { now += ms; await gate }
    })
    const ready = (): void => { printed = now; gate = null; open() }
    return { launcher, typed, ready, started: () => started, rounds: () => loops.getState().sessions[0].loopCount }
}

test('T1311 what a shell that exited printed last does not make the new one ready', async () => {
    const { launcher, typed, started, rounds, ready } = bench()
    const launched = launcher.launch('p')
    await expect.poll(started).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(typed).toEqual([])
    expect(rounds()).toBe(7)
    ready()
    await launched
    expect(typed).toEqual(['claude --resume abc\r'])
})

test('T1311 the same when the page starts that new shell at the same moment', async () => {
    const { launcher, typed, started, rounds, ready } = bench({ startedElsewhere: true })
    const launched = launcher.launch('p')
    await expect.poll(started).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(typed.filter((data) => data !== '\x03')).toEqual([])
    expect(rounds()).toBe(7)
    ready()
    await launched
    expect(typed.at(-1)).toBe('claude --resume abc\r')
})
