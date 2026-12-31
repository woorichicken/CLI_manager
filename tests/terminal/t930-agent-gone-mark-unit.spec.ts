import { expect, test } from '@playwright/test'
import { execFile } from 'child_process'
import { EventEmitter } from 'events'
import Module from 'module'
import { promisify } from 'util'
import { setTimeout as schedule } from 'node:timers'
import * as locator from '../../src/main/CodexSessionLocator'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

const { parseAgentProcesses } = locator
/** Set: `ps` is a program that ignores SIGTERM and runs this many seconds. */
let stuckFor = 0
const looksAtPs = { started: 0, running: 0 }
const readAgentProcesses: typeof locator.readAgentProcesses = async () => {
    if (!stuckFor) return locator.readAgentProcesses()
    looksAtPs.started++
    looksAtPs.running++
    try {
        return await locator.readAgentProcesses((_file, _args, options) => promisify(execFile)('/bin/sh', ['-c', `trap '' TERM; /bin/sleep ${stuckFor}`], { ...options, encoding: 'utf8' }))
    } finally { looksAtPs.running-- }
}

/** The real TerminalManager, without Electron and node-pty (whose build is for Electron). */
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const realLoad = loader._load
const absent: Record<string, unknown> = { './CodexSessionLocator': { ...locator, readAgentProcesses }, 'node-pty': {}, electron: { ipcMain: { handle() {}, on() {} }, app: { on() {}, getPath: () => '', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } } }
loader._load = (request, ...rest) => absent[request] ?? realLoad(request, ...rest)
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
loader._load = realLoad

/** T930 — a killed agent leaves its busy row on the screen. `state` stays busy; `agentGone` says only the shell is left. */
function fixture(over: { left?: string[]; hook?: object; shown?: boolean; remote?: object; ago?: number } = {}) {
    const looks = { count: 0 }
    const killed: string[] = []
    const session = { id: 's', name: 's', ...(over.remote ? { remote: over.remote } : {}) }
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: __dirname, sessions: [{ id: 'lead', name: 'lead' }, session, { id: 'other', name: 'other' }] }] }
    const at = Date.now() - (over.ago ?? 60_000)
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, showsLiveScreen: () => true, personTypedSince: () => false,
            killTerminal: (id: string) => killed.push(id), forgetSession() {},
            shellsLeft: async () => { looks.count++; return new Set(over.left ?? ['s']) }
        },
        mirror: {
            attach() {}, detach() {}, flush() {}, hasExited: () => false, size: () => ({ cols: 80, rows: 24 }), inputBox: () => null, screen: () => [],
            lastOutputAt: () => at, lastScreenChangeAt: () => at,
            showsBusy: () => over.shown ?? true, showsIdleInputBox: () => false,
            showsAwaitingInput: () => false, asksQuestion: () => false, isPartial: () => false
        },
        relations: { forget() {}, recordOpened() {}, inherit: () => 0 },
        sessionFolders: { list: () => [] },
        hookStatus: () => over.hook ?? null,
        broadcast() {}
    } as unknown as ControlApiDeps)
    const list = () => service.markAgentGone(service.listSessions({ scope: 'all' }))
    return { service, list, looks, killed, row: async () => (await list()).find(({ id }) => id === 's')! }
}

test('T930 the shell alone under a busy row is marked and still busy; one look serves the whole list', async () => {
    const it = fixture()
    expect((await it.list()).map(({ id, state, agentGone }) => [id, state, agentGone])).toEqual([['lead', 'busy', undefined], ['s', 'busy', true], ['other', 'busy', undefined]])
    expect(it.looks.count).toBe(1)
    expect(await fixture({ shown: false, hook: { source: 'hook', status: 'running', at: 1 } }).row()).toMatchObject({ state: 'busy', agentGone: true })
})

test('T930 without the mark the field is not there at all', async () => {
    expect(await fixture({ left: [] }).row()).not.toHaveProperty('agentGone')
})

for (const [what, over] of [
    ['a screen that still changes', { ago: 200 }],
    ['an idle session', { shown: false }],
    ['a session on another Mac', { remote: { host: 'mini' } }]
] as const) test(`T930 ${what} is not marked`, async () => {
    const it = fixture(over)
    expect(await it.row()).not.toHaveProperty('agentGone')
    if (!('remote' in over)) expect(it.looks.count).toBe(0)
})

test('T930 the mark changes no answer that acts: wait goes on and a guarded close refuses', async () => {
    const it = fixture()
    expect(await it.row()).toMatchObject({ agentGone: true })
    expect(await it.service.waitForIdle('s', { client: 'test', quietMs: 300, timeoutMs: 700 })).toMatchObject({ timedOut: true, session: { state: 'busy' } })
    expect(() => it.service.closeOwnedWork('s', 'lead')).toThrow()
    expect(it.killed).toEqual([])
})

const line = (pid: number, ppid: number, pgid: number, tpgid: number, args: string): string => `${pid} ${ppid} ${pgid} ${tpgid} Wed Dec 23 10:00:00 2026 ${args}`
const PS: Record<string, string[]> = {
    'the shell alone': [line(100, 1, 100, 100, '-zsh')],
    'Claude thinking': [line(100, 1, 100, 200, '-zsh'), line(200, 100, 200, 200, 'claude')],
    'Codex behind its node wrapper': [line(100, 1, 100, 200, '/bin/zsh -l'), line(200, 100, 200, 200, 'node /opt/bin/codex'), line(201, 200, 200, 200, '/opt/codex/codex')],
    'a tool that puts a shell of its own in front': [line(100, 1, 100, 300, '-zsh'), line(200, 100, 200, 300, 'claude'), line(300, 200, 300, 300, 'zsh -i')],
    'an agent stopped with Ctrl+Z, or work in the background': [line(100, 1, 100, 100, '-zsh'), line(200, 100, 200, 100, 'claude')],
    'work in the shell’s own process group': [line(100, 1, 100, 100, '-zsh'), line(200, 100, 100, 100, '/bin/sleep 60')],
    'an agent the shell exec-ed': [line(100, 1, 100, 100, 'claude')],
    'another program than a shell': [line(100, 1, 100, 100, 'ssh mini')],
    'a pid `ps` does not list': [line(7, 1, 7, 7, '-zsh')]
}
const manager = (rows: ReturnType<typeof parseAgentProcesses>, remote: string[] = []) => {
    const tm = new TerminalManager()
    Object.assign(tm, { terminals: new Map([['s', { pid: 100 }]]), remotePtys: new Map(remote.map((id) => [id, {}])), processes: { at: Date.now(), rows: Promise.resolve(rows) } })
    return tm
}
for (const [what, rows] of Object.entries(PS)) test(`T930 ps: ${what}`, async () => {
    expect([...await manager(parseAgentProcesses(rows.join('\n'))).shellsLeft(1_500)]).toEqual(what === 'the shell alone' ? ['s'] : [])
})

test('T930 ps that failed, and a terminal another Mac runs, leave no shell', async () => {
    expect((await manager(null).shellsLeft(1_500)).size).toBe(0)
    expect((await manager(parseAgentProcesses(PS['the shell alone'][0]), ['s']).shellsLeft(1_500)).size).toBe(0)
})

test('T930 readers share one ps until it is too old', async () => {
    const tm = manager(null) as unknown as { processes: { at: number; rows: object }; shellsLeft(ms: number): Promise<Set<string>> }
    tm.processes.at = 0
    const first = tm.shellsLeft(1_500), read = tm.processes
    await Promise.all([first, ...Array.from({ length: 30 }, () => tm.shellsLeft(1_500))])
    expect(tm.processes).toBe(read)
    read.at -= 2_000
    await tm.shellsLeft(1_500)
    expect(tm.processes).not.toBe(read)
})

test('T930 a ps that hangs costs no answer more than the age limit, and no second ps starts beside it', async () => {
    const tm = new TerminalManager()
    const timed = async (): Promise<number> => { const from = Date.now(); expect((await tm.shellsLeft(1_500)).size).toBe(0); return Date.now() - from }
    stuckFor = 4
    try {
        expect(await timed()).toBeLessThan(1_900)
        expect(looksAtPs).toEqual({ started: 1, running: 1 })
        expect(Math.max(await timed(), await timed())).toBeLessThan(300)
        expect(looksAtPs).toEqual({ started: 1, running: 1 })
        await expect.poll(() => looksAtPs.running, { timeout: 6_000 }).toBe(0)
    } finally { stuckFor = 0 }
    const read = (tm as unknown as { processes: object }).processes
    await tm.shellsLeft(1_500)
    expect((tm as unknown as { processes: object }).processes, 'a later reader asks again').not.toBe(read)
})

test('T930 the age limit does not hold the process open after ps answers', async () => {
    const tm = new TerminalManager()
    const age = 1_500
    const original = globalThis.setTimeout
    const timers: NodeJS.Timeout[] = []
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms: number, ...args: unknown[]) => {
        const timer = schedule(fn, ms, ...args)
        if (ms === age) timers.push(timer)
        return timer
    }) as typeof setTimeout
    try {
        await tm.shellsLeft(age)
        expect(timers).toHaveLength(1)
        expect(timers[0].hasRef()).toBe(false)
    } finally {
        globalThis.setTimeout = original
        for (const timer of timers) clearTimeout(timer)
    }
})

const claude = (over: object = {}): ReturnType<typeof parseAgentProcesses> => {
    const row = { pid: 100, ppid: 1, pgid: 100, tpgid: 101, startedAt: 1, command: '-zsh', argv: '-zsh' }
    return [row, { ...row, pid: 101, ppid: 100, pgid: 101, command: 'claude', argv: 'claude', ...over }]
}
const lookingAt = (rows: ReturnType<typeof parseAgentProcesses> | null, remote: string[] = []) => {
    const tm = new TerminalManager()
    Object.assign(tm, { terminals: new Map([['s', { pid: 100 }]]), remotePtys: new Map(remote.map((id) => [id, {}])), frontLook: { at: performance.now(), rows: Promise.resolve(rows) } })
    return tm
}

test('T2132 Claude Code in front is told from another program, a job behind the shell, another Mac\'s session and a failed ps', async () => {
    expect(await lookingAt(claude()).claudeInFront('s')).toBe(true)
    expect(await lookingAt(claude({ command: 'codex', argv: 'codex' })).claudeInFront('s')).toBe(false)
    expect(await lookingAt(claude({ tpgid: 100 })!.map((row) => ({ ...row, tpgid: 100 }))).claudeInFront('s')).toBe(false)
    expect(await lookingAt(claude(), ['s']).claudeInFront('s')).toBe(false)
    expect(await lookingAt(null).claudeInFront('s')).toBe(false)
    expect(await lookingAt(claude()).claudeInFront('gone')).toBe(false)
})

test('T2132 a ps that hangs costs a second and a half once, starts no second one, and keeps nothing from the session list', async () => {
    const tm = new TerminalManager()
    Object.assign(tm, { terminals: new Map([['s', { pid: 100 }]]) })
    stuckFor = 3
    looksAtPs.started = 0
    try {
        const from = performance.now()
        expect(await Promise.all(Array.from({ length: 30 }, () => tm.claudeInFront('s')))).not.toContain(true)
        expect(performance.now() - from).toBeLessThan(1_800)
        const again = performance.now()
        expect(await tm.claudeInFront('s')).toBe(false)
        expect(performance.now() - again).toBeLessThan(100)
        expect(looksAtPs.started).toBe(1)
        stuckFor = 0
        const listed = performance.now()
        await tm.shellsLeft(1_500)
        expect(performance.now() - listed).toBeLessThan(1_000)
        await expect.poll(() => looksAtPs.running, { timeout: 6_000 }).toBe(0)
    } finally { stuckFor = 0 }
})

test('T2132 askers within a second and a half share one ps', async () => {
    const tm = new TerminalManager()
    Object.assign(tm, { terminals: new Map([['s', { pid: 100 }]]) })
    stuckFor = 0.01
    looksAtPs.started = 0
    try {
        for (let time = 0; time < 20; time++) await tm.claudeInFront('s')
        expect(looksAtPs.started).toBe(1)
        await new Promise((resolve) => schedule(resolve, 1_600))
        await tm.claudeInFront('s')
        expect(looksAtPs.started).toBe(2)
    } finally { stuckFor = 0 }
})
