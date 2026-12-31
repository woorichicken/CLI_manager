import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { appendFileSync, readFileSync } from 'fs'
import Module from 'module'
import { join } from 'path'
import ts from 'typescript'
import * as locator from '../../src/main/CodexSessionLocator'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ApiErrorTails } from '../../src/main/transcript/apiError'

/**
 * T2170 — `/wait` said a session had settled while the subagents its turn had started still ran.
 *
 * Claude Code 2.1.358's own screens (fixtures/claude-358) go through the real mirror, process reading and API service.
 */
test.describe.configure({ mode: 'parallel' })

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const realLoad = loader._load
/** What `ps` prints (null when it fails), and how often it ran. */
let ps: string | null = ''
let looks = 0
const absent: Record<string, unknown> = {
    './CodexSessionLocator': { ...locator, readAgentProcesses: async () => { looks++; return ps === null ? null : locator.parseAgentProcesses(ps) } },
    'node-pty': {}, electron: { ipcMain: { handle() {}, on() {} }, app: { on() {}, getPath: () => '', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }
}
loader._load = (request, ...rest) => absent[request] ?? realLoad(request, ...rest)
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
loader._load = realLoad

const index = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8')
const code = /^const apiErrorMisses = [\s\S]*?(?=^const apiErrorReader =)/m.exec(index)?.[0]
const reader = /^const lastTurnApiError = [\s\S]*?(?=^const sizeHandover =)/m.exec(index)?.[0]
if (!code || !reader) throw new Error('index.ts no longer reads a failed turn this way')
const failedTurn = ts.transpileModule(`${code}${reader}\nreturn { lastTurnError: ${/^ {4}lastTurnError: (\(sessionId\) => .*),$/m.exec(index)?.[1] ?? 'undefined'} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

const recorded = (name: string): string[] => readFileSync(join(__dirname, `fixtures/claude-358/${name}.txt`), 'utf8').trimEnd().split('\n')
const FINISHED = recorded('finished-40')
const WAITS_40 = recorded('agents-wait-40')
const STOPPED = recorded('stopped-120')

const row = (pid: number, ppid: number, front: number, args: string): string => `${pid} ${ppid} ${pid} ${front} Wed Dec 23 10:00:00 2026 ${args}`
const CLAUDE = [row(100, 1, 200, '-zsh'), row(200, 100, 200, 'claude')].join('\n')
const SHELL_LEFT = row(100, 1, 100, '-zsh')
const TMUX = [row(100, 1, 200, '-zsh'), row(200, 100, 200, 'tmux attach')].join('\n')

async function session(screen: string[], cols = 40, rows = 9, remote = false, transcript?: string) {
    ps = CLAUDE
    looks = 0
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols, rows }), hasTerminal: () => true } as never)
    events.emit('created', 's', cols, rows)
    const manager = new TerminalManager()
    const inside = manager as unknown as { terminals: Map<string, object>; remotePtys: Map<string, object> }
    inside.terminals.set('s', { pid: 100 })
    if (remote) inside.remotePtys.set('s', {})
    const { lastTurnError } = new Function('claudeSessionFor', 'apiErrorReader', 'apiErrorTails', 'terminalManager', 'terminalMirror', failedTurn)(
        () => (transcript ? { cliSessionId: 'c', cwd: '/tmp' } : undefined), { locate: () => [transcript], claudeFileAt: () => transcript },
        new ApiErrorTails(), { foregroundProgram: async () => (ps === SHELL_LEFT ? null : '200') }, mirror) as Pick<ControlApiDeps, 'lastTurnError'>
    const store = new Map<string, unknown>([['workspaces', [{ id: 'w', name: 'w', path: '/tmp', sessions: [{ id: 's', name: 's' }] }]]])
    const service = new ControlApiService({
        store, mirror, lastTurnError, broadcast() {}, hookStatus: () => null, relations: { list: () => [], forget() {} },
        terminals: { events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, showsLiveScreen: () => true, claudeInFront: (id: string) => manager.claudeInFront(id) }
    } as unknown as ControlApiDeps)
    const print = async (text: string): Promise<void> => { events.emit('output', 's', text); await mirror.flush('s') }
    const show = (next: string[]): Promise<void> => print(`\x1b[2J\x1b[H${next.join('\r\n')}`)
    await show(screen)
    return {
        service, show, print,
        end: (): void => { events.emit('exited', 's') },
        wait: async (timeoutMs = 2500, signal?: AbortSignal) => {
            const { timedOut, waitedMs, session: { state, awaitingInput } } = await service.waitForIdle('s', { timeoutMs, signal })
            return { timedOut, state, awaitingInput, waitedMs }
        }
    }
}
const SETTLED = { timedOut: false, state: 'idle', awaitingInput: false }
const STILL_BUSY = { timedOut: true, state: 'busy', awaitingInput: false }
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

for (const [what, name, cols, rows] of [
    ['a 40-column pane, where the waiting row wraps', 'agents-wait-40', 40, 9],
    ['a pane of 14 rows, whose panel names no subagent', 'agents-wait-low', 100, 14],
    ['a full pane whose clock stands still', 'agents-wait-120', 120, 40],
    ['a full pane with the command menu open', 'agents-wait-menu-120', 120, 40],
    ['a full pane in shell mode', 'agents-wait-shell-mode-120', 120, 40]
] as const) {
    test(`T2170 still busy while the agents run, settled after them: ${what}`, async () => {
        const s = await session(recorded(name), cols, rows)
        expect(await s.wait()).toMatchObject(STILL_BUSY)
        await s.show(FINISHED)
        expect(await s.wait(5000)).toMatchObject(SETTLED)
    })
}

test('T2170 one wait goes on over the agents and comes back when the last is done', async () => {
    const s = await session(WAITS_40)
    const waited = s.wait(20_000)
    await later(2000)
    await s.show(WAITS_40.map((line) => line.replace('for 3 background agents', 'for 1 background agent')))
    await later(2000)
    await s.show(FINISHED)
    const result = await waited
    expect(result).toMatchObject(SETTLED)
    expect(result.waitedMs).toBeGreaterThan(4000)
    expect(result.waitedMs).toBeLessThan(10_000)
})

test('T2170 the question a waiting Claude Code asks ends the wait at once', async () => {
    const s = await session(recorded('agents-wait-120'), 120, 40)
    const waited = s.wait(20_000)
    await later(2000)
    await s.show(recorded('agents-question-120'))
    expect(await waited).toMatchObject({ timedOut: false, awaitingInput: true })
    await s.show(recorded('agents-permission-120'))
    expect(await s.wait()).toMatchObject({ timedOut: false, awaitingInput: true })
})

const failure = (text: string): string => JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text }] } }) + '\n'
for (const [what, words] of [
    ['the connection dropped', 'API Error: Connection dropped (ECONNRESET).'],
    ['the usage limit was reached', "You've hit your session limit · resets 3pm"]
] as const) {
    test(`T2170 a turn that failed does not wait for its agents; the next turn does: ${what}`, async ({}, info) => {
        const file = info.outputPath('c.jsonl')
        appendFileSync(file, failure(words))
        const s = await session(WAITS_40, 40, 9, false, file)
        const failed = await s.wait(10_000)
        expect(failed).toMatchObject(SETTLED)
        expect(failed.waitedMs).toBeLessThan(4000)
        appendFileSync(file, JSON.stringify({ type: 'user', message: { content: 'go on' } }) + '\n')
        expect(await s.wait()).toMatchObject(STILL_BUSY)
    })
}

test('T2170 a wait of five seconds asks `ps` at most three times', async () => {
    const s = await session(WAITS_40)
    expect(await s.wait(5000)).toMatchObject(STILL_BUSY)
    expect(looks).toBeGreaterThan(0)
    expect(looks).toBeLessThanOrEqual(3)
})

test('T2170 a wait whose time is up before its pause says so too', async () => {
    const s = await session(WAITS_40)
    await later(2000)
    for (const input of [{ timeoutMs: 0 }, { timeoutMs: 300 }, { timeoutMs: 600, quietMs: 10_000 }]) {
        const { timedOut, session: { state } } = await s.service.waitForIdle('s', input)
        expect.soft({ timedOut, state }, JSON.stringify(input)).toEqual({ timedOut: true, state: 'busy' })
    }
    expect(looks).toBeLessThanOrEqual(3)
    await s.show(FINISHED)
    await later(2000)
    expect(await s.wait(0)).toMatchObject({ timedOut: true, state: 'idle' })
})

test('T2170 a full pane whose clock moves waits by its clock, and asks no `ps`', async () => {
    const rows = recorded('agents-wait-120')
    const s = await session(rows, 120, 40)
    let second = 1
    const clock = setInterval(() => { second++; void s.show(rows.map((line) => line.replace(/(◯.* )1s$/, `$1${second}s`))) }, 1000)
    try {
        expect(await s.wait()).toMatchObject(STILL_BUSY)
        expect(looks).toBe(0)
    } finally { clearInterval(clock) }
})

const shellOnly = recorded('shell-only-120')
for (const [what, screen] of [
    ['only a background shell runs', shellOnly],
    ['only a shell and a monitor run', shellOnly.map((line) => line.replace('· 1 shell ·', '· 1 shell, 1 monitor ·'))],
    ['only a resting teammate is left', [...STOPPED.filter((line) => !line.includes('◯')), '  ◯ peer  Run isolated fixture teammate'.padEnd(94) + 'idle']],
    ['the person stopped the agents', STOPPED],
    ['the answer quotes the waiting row', recorded('quoted-120')],
    ['Claude Code was killed', recorded('killed-100')]
] as const) {
    test(`T2170 settled as before: ${what}`, async () => {
        const s = await session([...screen], 120, 40)
        expect(await s.wait(5000)).toMatchObject(SETTLED)
        expect(looks).toBe(0)
    })
}

for (const [what, processes] of [['only its shell is left', SHELL_LEFT], ['it runs inside tmux', TMUX], ['`ps` fails', null]] as const) {
    test(`T2170 settled as before with the waiting row still drawn: ${what}`, async () => {
        const s = await session(WAITS_40)
        ps = processes
        expect(await s.wait(5000)).toMatchObject(SETTLED)
    })
}

test('T2170 settled as before: the session runs on another Mac', async () => {
    const s = await session(WAITS_40, 40, 9, true)
    expect(await s.wait(5000)).toMatchObject(SETTLED)
    expect(looks).toBe(0)
})

test('T2170 a wait over the agents ends with Claude Code, with its terminal, and with the caller', async () => {
    const died = await session(WAITS_40)
    const overDeath = died.wait(20_000)
    await later(2000)
    ps = SHELL_LEFT
    expect(await overDeath).toMatchObject(SETTLED)

    const ended = await session(WAITS_40)
    const overEnd = ended.wait(20_000)
    await later(2000)
    ended.end()
    expect(await overEnd).toMatchObject({ timedOut: false, state: 'exited' })

    const left = await session(WAITS_40)
    const caller = new AbortController()
    const overCaller = left.wait(20_000, caller.signal)
    await later(2000)
    caller.abort()
    expect((await overCaller).waitedMs).toBeLessThan(5000)

    const released = await session(WAITS_40)
    const overRelease = released.wait(20_000)
    await later(2000)
    released.service.releaseSession('s')
    await expect(overRelease).rejects.toMatchObject({ status: 409, code: 'disconnected' })
})
