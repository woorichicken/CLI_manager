import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/** T930 — a killed agent leaves its busy row on the screen; with only the shell left, the session is not busy. */
function fixture(front: { child: boolean; program: string | null }, over: { hook?: object; shown?: boolean; remote?: object } = {}) {
    const looks = { count: 0 }
    const killed: string[] = []
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: __dirname, sessions: [{ id: 'lead', name: 'lead' }, { id: 's', name: 's', ...(over.remote ? { remote: over.remote } : {}) }] }] }
    const screen = { changedAt: Date.now() - 60_000 }
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, showsLiveScreen: () => true, personTypedSince: () => false,
            killTerminal: (id: string) => killed.push(id), forgetSession() {},
            hasChildProcess: async () => { looks.count++; return front.child },
            foregroundProgram: async () => front.program
        },
        mirror: {
            attach() {}, detach() {}, flush() {}, hasExited: () => false, size: () => ({ cols: 80, rows: 24 }), inputBox: () => null, screen: () => [],
            lastOutputAt: () => screen.changedAt, lastScreenChangeAt: () => screen.changedAt,
            showsBusy: () => over.shown ?? true, showsIdleInputBox: () => false,
            showsAwaitingInput: () => false, asksQuestion: () => false, isPartial: () => false
        },
        relations: { forget() {}, recordOpened() {}, inherit: () => 0 },
        sessionFolders: { list: () => [] },
        hookStatus: () => over.hook ?? null,
        broadcast() {}
    } as unknown as ControlApiDeps)
    const state = async () => (await service.withStateNow([service.getSession('s')]))[0].state
    return { service, state, looks, screen, front, killed }
}
const SHELL_ALONE = { child: false, program: null }

test('T930 the shell alone under a busy row reads idle, also when a hook still says running', async () => {
    expect(await fixture(SHELL_ALONE).state()).toBe('idle')
    expect(await fixture(SHELL_ALONE, { shown: false, hook: { source: 'hook', status: 'running', at: 1 } }).state()).toBe('idle')
})

for (const [what, front] of [
    ['an agent in front', { child: true, program: '4242' }],
    ['an agent the shell exec-ed', { child: false, program: '4242' }],
    ['an agent started by the shell’s own startup file, or stopped with Ctrl+Z', { child: true, program: null }],
    ['a front `ps` could not tell', { child: false, program: 'unknown' }]
] as const) test(`T930 ${what} stays busy`, async () => {
    expect(await fixture(front).state()).toBe('busy')
})

test('T930 every answer looks again: work that starts, or dies, without a change on the screen', async () => {
    const it = fixture({ ...SHELL_ALONE })
    expect(await it.state()).toBe('idle')
    Object.assign(it.front, { child: true, program: '4343' })
    expect(await it.state()).toBe('busy')
    const wait = it.service.waitForIdle('s', { client: 'test', quietMs: 300, timeoutMs: 700 })
    expect(await wait).toMatchObject({ timedOut: true, session: { state: 'busy' } })
    Object.assign(it.front, SHELL_ALONE)
    expect(await it.service.waitForIdle('s', { client: 'test', quietMs: 300, timeoutMs: 2_000 })).toMatchObject({ timedOut: false, session: { state: 'idle' } })
})

test('T930 only a quiet session that shows work costs a look', async () => {
    const quiet = fixture({ ...SHELL_ALONE }, { shown: false })
    expect(await quiet.state()).toBe('idle')
    const drawing = fixture({ ...SHELL_ALONE })
    drawing.screen.changedAt = Date.now()
    expect(await drawing.state()).toBe('busy')
    expect(quiet.looks.count + drawing.looks.count).toBe(0)
})

test('T930 a close after that idle keeps a session that works again; a dead one closes and leaves nothing behind', async () => {
    const it = fixture({ ...SHELL_ALONE })
    expect(await it.state()).toBe('idle')
    Object.assign(it.front, { child: true, program: '4343' })
    await expect(it.service.closeSessionUnlessDraft('s')).rejects.toMatchObject({ code: 'busy' })
    expect(() => it.service.closeOwnedWork('s', 'lead')).toThrow()
    expect(it.killed).toEqual([])
    Object.assign(it.front, SHELL_ALONE)
    const late = it.state()
    await it.service.closeSessionUnlessDraft('s')
    await late
    expect(it.killed).toEqual(['s'])
    expect((it.service as unknown as { shellLeftIdle: Set<string> }).shellLeftIdle.size).toBe(0)
})
