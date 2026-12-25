import { expect, test } from '@playwright/test'
import { LoopManager } from '../../src/main/LoopManager'
import type { LoopDetectionConfig, LoopSession } from '../../src/shared/types'

const PATTERN: LoopDetectionConfig = { countMode: 'settle', debounceMs: 0, customPattern: 'ROUND DONE' }

function saved(session: Partial<LoopSession>, loopDetection: LoopDetectionConfig = PATTERN): Record<string, unknown> {
    return {
        settings: { loopDetection },
        loopProjects: [{ id: 'p', name: 'Digest', path: '/w', sourceWorkspaceId: 'w', createdAt: 1 }],
        loopSessions: [{ id: 's', loopProjectId: 'p', terminalId: 'term', cliToolName: 'claude', status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 1, ...session }]
    }
}

function start(state: Record<string, unknown>) {
    const store = {
        get: (key: string) => structuredClone(state[key]),
        set: (key: string, value: unknown) => { state[key] = structuredClone(value) }
    }
    const terminals: { onOutput?: (id: string, data: string) => void; writeToTerminal: () => void } = { writeToTerminal() {} }
    const loops = new LoopManager(store, terminals as never, { rewriteCommand: () => null } as never, () => {})
    return { loops, output: (data: string) => terminals.onOutput!('term', data), session: () => loops.getState().sessions[0] }
}

test('T1300 the rounds of a loop go on from the saved number when the app starts again', () => {
    const state = saved({})
    const first = start(state)
    for (let i = 0; i < 3; i++) first.output('ROUND DONE\n')
    expect(first.session()).toMatchObject({ loopCount: 3 })

    const second = start(state)
    expect(second.session()).toMatchObject({ loopCount: 3 })
    second.output('ROUND DONE\n')
    expect(second.session()).toMatchObject({ loopCount: 4 })
    expect(second.session().recentLoops!.map((round) => round.index)).toEqual([1, 2, 3, 4])
})

test('T1300 a round just before the app went is not counted twice within the debounce', () => {
    const second = start(saved({ loopCount: 3, lastLoopAt: Date.now() }, { ...PATTERN, debounceMs: 60_000 }))
    second.output('ROUND DONE\n')
    expect(second.session()).toMatchObject({ loopCount: 3 })
})

test('T1300 a round counted by a clock that was ahead, put right while the app was closed, does not hold the next ones back', () => {
    const second = start(saved({ loopCount: 3, lastLoopAt: Date.now() + 3_600_000 }))
    second.output('ROUND DONE\n')
    expect(second.session()).toMatchObject({ loopCount: 4 })
})

test('T1300 a restarted loop still counts from zero, and a new one starts there', () => {
    const { loops, output, session } = start(saved({ loopCount: 7, lastLoopAt: 5 }))
    loops.relaunch('s')
    expect(session()).toMatchObject({ loopCount: 0, lastLoopAt: null })
    output('ROUND DONE\n')
    expect(session()).toMatchObject({ loopCount: 1 })

    const fresh = start({ ...saved({}), loopSessions: [] })
    fresh.loops.openTerminal('p')
    expect(fresh.session()).toMatchObject({ loopCount: 0 })
})
