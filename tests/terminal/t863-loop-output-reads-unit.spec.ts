import { expect, test } from '@playwright/test'
import { LoopManager } from '../../src/main/LoopManager'
import type { LoopSession } from '../../src/shared/types'

/** Counts reads: electron-store's `get` reads and parses the whole config file each time. */
function setup(saved: Record<string, unknown> = {}) {
    const state: Record<string, unknown> = structuredClone(saved)
    const reads: string[] = []
    const store = {
        get: (key: string) => {
            reads.push(key)
            return structuredClone(state[key])
        },
        set: (key: string, value: unknown) => { state[key] = structuredClone(value) }
    }
    const terminals: { onOutput?: (id: string, data: string) => void; writeToTerminal: () => void } = { writeToTerminal() {} }
    const broadcasts: string[] = []
    const loops = new LoopManager(store, terminals as never, { rewriteCommand: () => null } as never,
        (payload) => { broadcasts.push(payload.state?.sessions.map((s) => s.status).join(',') ?? '') })
    return { state, reads, loops, broadcasts, output: (id: string, data = 'x') => terminals.onOutput!(id, data), saved: () => state.loopSessions as LoopSession[] }
}

const WORKSPACE = { workspaces: [{ id: 'w', name: 'w', path: '/w', sessions: [] }] }

test('T863 output of a terminal that is no loop reads nothing from the config file', () => {
    const { reads, output } = setup()
    reads.length = 0
    for (let i = 0; i < 1000; i++) output('ordinary')
    expect(reads).toEqual([])
})

test('T863 a running loop that keeps printing reads nothing either', () => {
    const { reads, output, loops } = setup(WORKSPACE)
    const loop = loops.openTerminal(loops.promote('w').projects[0].id)!
    output(loop.terminalId)
    reads.length = 0
    for (let i = 0; i < 1000; i++) output(loop.terminalId)
    expect(reads).toEqual([])
    loops.remove(loop.loopProjectId)
})

test('T863 what changes a loop is still saved, and a restarted app goes on from it', () => {
    const first = setup(WORKSPACE)
    const loop = first.loops.openTerminal(first.loops.promote('w').projects[0].id)!
    first.output(loop.terminalId)
    expect(first.saved().map((s) => s.status)).toEqual(['running'])
    first.loops.noteCliSession({ terminalId: loop.terminalId, cliToolName: 'claude', cliSessionId: 'c-1' })
    expect(first.saved()[0].cliSessionId).toBe('c-1')

    const second = setup(first.state)
    expect(second.loops.getState().sessions).toEqual(first.saved())
    first.loops.remove(loop.loopProjectId)
    expect(first.saved()).toEqual([])
    first.output(loop.terminalId)
    expect(first.saved()).toEqual([])
})

test('T863 a state handed out does not change under its reader, nor changes what is kept', () => {
    const { loops, output } = setup(WORKSPACE)
    const loop = loops.openTerminal(loops.promote('w').projects[0].id)!
    const before = loops.getState()
    output(loop.terminalId)
    expect(before.sessions[0].status).toBe('ready')
    before.sessions[0].loopCount = 99
    expect(loops.getState().sessions[0]).toMatchObject({ status: 'running', loopCount: 0 })
    loops.remove(loop.loopProjectId)
})

test('T863 a quiet loop settles to ready, on disk and in the broadcast', async () => {
    const { loops, output, saved, broadcasts } = setup(WORKSPACE)
    const loop = loops.openTerminal(loops.promote('w').projects[0].id)!
    output(loop.terminalId)
    await expect.poll(() => saved()[0].status, { timeout: 5000 }).toBe('ready')
    expect(broadcasts.slice(-1)).toEqual(['ready'])
    loops.remove(loop.loopProjectId)
})
