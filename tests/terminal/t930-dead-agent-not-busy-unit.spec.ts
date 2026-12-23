import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/** T930 — a killed agent leaves its busy row on the screen; with only the shell left, the session is not busy. */
function fixture(front: { child: boolean; program: string | null }, over: { hook?: object; shown?: boolean; remote?: object } = {}) {
    const looks = { count: 0 }
    const screen = { changedAt: Date.now() - 60_000 }
    const service = new ControlApiService({
        store: { get: () => [{ id: 'w', name: 'w', path: __dirname, sessions: [{ id: 's', name: 's', ...(over.remote ? { remote: over.remote } : {}) }] }], set() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true,
            hasChildProcess: async () => { looks.count++; return front.child },
            foregroundProgram: async () => front.program
        },
        mirror: {
            attach() {}, flush() {}, hasExited: () => false, size: () => ({ cols: 80, rows: 24 }), inputBox: () => null, screen: () => [],
            lastOutputAt: () => screen.changedAt, lastScreenChangeAt: () => screen.changedAt,
            showsBusy: () => over.shown ?? true, showsIdleInputBox: () => false,
            showsAwaitingInput: () => false, asksQuestion: () => false, isPartial: () => false
        },
        relations: { forget() {}, recordOpened() {} },
        sessionFolders: { list: () => [] },
        hookStatus: () => over.hook ?? null,
        broadcast() {}
    } as unknown as ControlApiDeps)
    const state = () => service.listSessions({ scope: 'all' })[0].state
    /** The first look asks, the next one reads the answer. */
    const settled = async () => { state(); await new Promise((r) => setTimeout(r, 5)); return state() }
    return { state, settled, looks, screen, front }
}
const SHELL_ALONE = { child: false, program: null }

test('T930 the shell alone under a busy row reads idle, also when a hook still says running', async () => {
    const killed = fixture(SHELL_ALONE)
    expect(killed.state()).toBe('busy')
    expect(await killed.settled()).toBe('idle')
    expect(await fixture(SHELL_ALONE, { shown: false, hook: { source: 'hook', status: 'running', at: 1 } }).settled()).toBe('idle')
})

for (const [what, front] of [
    ['an agent in front', { child: true, program: '4242' }],
    ['an agent the shell exec-ed', { child: false, program: '4242' }],
    ['an agent started by the shell’s own startup file, or stopped with Ctrl+Z', { child: true, program: null }],
    ['a front `ps` could not tell', { child: false, program: 'unknown' }]
] as const) test(`T930 ${what} stays busy`, async () => {
    expect(await fixture(front).settled()).toBe('busy')
})

test('T930 the processes are looked at once per quiet spell, and never for a session that shows no work', async () => {
    const working = fixture({ child: true, program: '4242' })
    for (let i = 0; i < 20; i++) await working.settled()
    expect(working.looks.count).toBe(1)
    Object.assign(working.front, SHELL_ALONE)
    working.screen.changedAt = Date.now() - 5_000
    expect(await working.settled()).toBe('idle')
    // the agent is started again: its output is work, and the old answer does not outlive it
    Object.assign(working.front, { child: true, program: '4343' })
    working.screen.changedAt = Date.now()
    expect(working.state()).toBe('busy')
    working.screen.changedAt = Date.now() - 4_000
    expect(await working.settled()).toBe('busy')
    const quiet = fixture(SHELL_ALONE, { shown: false })
    expect(await quiet.settled()).toBe('idle')
    expect(quiet.looks.count).toBe(0)
})
