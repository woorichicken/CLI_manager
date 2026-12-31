import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdtempSync } from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { awaitsAgent, REMOTE_AGENT_STARTING, REMOTE_RESUME_GRACE_MS, type RemoteStart } from '../../src/main/remoteResume'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import type { Workspace } from '../../src/shared/types'

/** T865 — a new remote shell that still waits for its agent is quiet, but not at rest: it reads `starting` and /wait goes on. */
const SHELL_MARK = 'pty-1'

function fixture(shell: Partial<NonNullable<RemoteStart['shell']>> = {}, connection: () => string | null = () => null, remote: object | null = { host: 'mini' }) {
    const start = { mark: SHELL_MARK as string | null, since: Date.now(), agent: true, ...shell }
    let data: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'w', path: __dirname, sessions: [{ id: 's', name: 'remote', ...(remote ? { remote } : {}) }] }]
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
        remoteInputRefusal: () => connection() ?? (awaitsAgent(start, () => SHELL_MARK) ? REMOTE_AGENT_STARTING : null),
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
    let agentIsThere = false
    setTimeout(() => { start.mark = null; agentIsThere = true }, 600)
    const result = await wait(5000)
    expect(agentIsThere).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(result.session.state).toBe('idle')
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

/** The launcher's own markers, read as the app reads them; `fail` and `drop` are what ssh's 255 prints. */
function connection() {
    const sessions = new RemoteSessions({ dir: mkdtempSync(path.join(os.tmpdir(), 't865-')) })
    sessions.launchCommand('s', { host: 'mini' })
    const say = (marker: string) => sessions.noteOutput('s', `\x1b]6973;climanager-remote;${marker}\x07`)
    return { say, refusal: () => sessions.inputRefusal('s', true) }
}

for (const [what, markers] of [
    ['that still connects', ['connecting']],
    ['whose host ssh never reached', ['connecting', 'waiting:2']],
    ['whose connection dropped', ['connecting', 'connected', 'waiting:2']]
] as const) {
    test(`a remote session ${what} reads starting and the wait does not end until it is connected`, async () => {
        const { say, refusal } = connection()
        markers.forEach(say)
        const { wait } = fixture({ agent: false }, refusal)
        expect(await wait(600)).toMatchObject({ timedOut: true, session: { state: 'starting' } })
        setTimeout(() => say('connected'), 300)
        const result = await wait(5000)
        expect(result).toMatchObject({ timedOut: false, session: { state: 'idle' } })
        expect(result.waitedMs).toBeGreaterThanOrEqual(300)
    })
}

test('a session of this Mac is not asked about a connection', async () => {
    const result = await fixture({}, () => { throw new Error('asked') }, null).wait(5000)
    expect(result).toMatchObject({ timedOut: false, session: { state: 'idle' } })
})
