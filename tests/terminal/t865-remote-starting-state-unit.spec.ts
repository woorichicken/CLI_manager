import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { awaitsAgent, REMOTE_RESUME_GRACE_MS, type RemoteStart } from '../../src/main/remoteResume'
import type { Workspace } from '../../src/shared/types'

/** T865 — a new remote shell that still waits for its agent is quiet, but not at rest: it reads `starting` and /wait goes on. */
const SHELL_MARK = 'pty-1'

function fixture(shell: Partial<NonNullable<RemoteStart['shell']>> = {}) {
    const start = { mark: SHELL_MARK as string | null, since: Date.now(), agent: true, ...shell }
    let data: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'w', path: __dirname, sessions: [{ id: 's', name: 'remote', remote: { host: 'mini' } }] }]
    }
    const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: Workspace[]) => { data = { ...data, [key]: value } } }
    const service = new ControlApiService({
        store,
        terminals: { events: new EventEmitter(), hasTerminal: () => true },
        mirror: {
            attach() {}, flush() {}, inputBox: () => null, hasExited: () => false, screen: () => ['mini %'], size: () => ({ cols: 80, rows: 24 }),
            lastOutputAt: () => 0, lastScreenChangeAt: () => 0, showsBusy: () => false, showsIdleInputBox: () => false,
            showsAwaitingInput: () => false, asksQuestion: () => false, isPartial: () => false
        },
        relations: { forget() {}, recordOpened() {} },
        hookStatus: () => null,
        awaitsRemoteAgent: () => awaitsAgent(start, () => SHELL_MARK),
        broadcast() {}
    } as unknown as ControlApiDeps)
    const wait = (timeoutMs: number) => service.waitForIdle('s', { timeoutMs, quietMs: 200 })
    return { start, wait }
}

test('a remote session waiting for its agent reads starting and the wait does not end', async () => {
    const result = await fixture().wait(1200)
    expect(result.timedOut).toBe(true)
    expect(result.session.state).toBe('starting')
})

test('the same wait ends once the agent is there', async () => {
    const { start, wait } = fixture()
    setTimeout(() => { start.mark = null }, 600)
    const result = await wait(5000)
    expect(result.timedOut).toBe(false)
    expect(result.session.state).toBe('idle')
    expect(result.waitedMs).toBeGreaterThanOrEqual(600)
})

for (const [what, shell] of [
    ['whose command opens no agent', { agent: false }],
    ['whose agent ended or never started, the shell alone again', { mark: null }],
    ['whose agent did not show up in time', { since: Date.now() - REMOTE_RESUME_GRACE_MS }]
] as const) {
    test(`a remote session ${what} goes idle as before`, async () => {
        const result = await fixture(shell).wait(5000)
        expect(result.timedOut).toBe(false)
        expect(result.session.state).toBe('idle')
    })
}
