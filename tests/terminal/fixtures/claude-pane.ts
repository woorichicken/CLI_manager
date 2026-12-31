import { EventEmitter } from 'events'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import Module from 'module'
import { tmpdir } from 'os'
import { join } from 'path'
import { ChecklistStore } from '../../../src/main/ChecklistStore'
import * as locator from '../../../src/main/CodexSessionLocator'
import { ControlApiService, type ControlApiDeps } from '../../../src/main/ControlApiService'
import { TerminalMirror } from '../../../src/main/TerminalMirror'
import type { TerminalSession, Workspace } from '../../../src/shared/types'

/** Claude Code 2.1.358's own screens (fixtures/claude-358) in the real mirror, process reading and API service. */
const row = (pid: number, ppid: number, front: number, args: string): string => `${pid} ${ppid} ${pid} ${front} Wed Dec 23 10:00:00 2026 ${args}`
export const PROCESSES = {
    claude: [row(100, 1, 200, '-zsh'), row(200, 100, 200, 'claude')].join('\n'),
    shellLeft: row(100, 1, 100, '-zsh'),
    tmux: [row(100, 1, 200, '-zsh'), row(200, 100, 200, 'tmux attach')].join('\n')
}

/** What `ps` prints (null when it fails), what holds its answer back, and how often it ran. */
export const ps = { out: '' as string | null, held: undefined as Promise<void> | undefined, looks: 0 }

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const realLoad = loader._load
const absent: Record<string, unknown> = {
    './CodexSessionLocator': { ...locator, readAgentProcesses: async () => { ps.looks++; await ps.held; return ps.out === null ? null : locator.parseAgentProcesses(ps.out) } },
    'node-pty': {}, electron: { ipcMain: { handle() {}, on() {} }, app: { on() {}, getPath: () => '', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }
}
loader._load = (request, ...rest) => absent[request] ?? realLoad(request, ...rest)
const MANAGER = require.resolve('../../../src/main/TerminalManager')
delete require.cache[MANAGER]
const { TerminalManager } = require('../../../src/main/TerminalManager') as typeof import('../../../src/main/TerminalManager')
delete require.cache[MANAGER]
loader._load = realLoad

export const recorded = (name: string): string[] => readFileSync(join(__dirname, `claude-358/${name}.txt`), 'utf8').trimEnd().split('\n')
export const FINISHED = recorded('finished-40')
export const WAITS_40 = recorded('agents-wait-40')

const STOPPED = recorded('stopped-120')
const SHELL_ONLY = recorded('shell-only-120')
/** Panes whose clock stands still or is not drawn. */
export const AGENTS_RUN: Array<[what: string, screen: string[], cols: number, rows: number]> = [
    ['a 40-column pane, where the waiting row wraps', WAITS_40, 40, 9],
    ['a pane of 14 rows, whose panel names no subagent', recorded('agents-wait-low'), 100, 14],
    ['a full pane whose clock stands still', recorded('agents-wait-120'), 120, 40]
]
export const NO_AGENT_RUNS: Array<[what: string, screen: string[], processes?: string]> = [
    ['only a resting teammate is left', [...STOPPED.filter((line) => !line.includes('◯')), '  ◯ peer  Run isolated fixture teammate'.padEnd(94) + 'idle']],
    ['the person stopped the agents', STOPPED],
    ['the answer quotes the waiting row', recorded('quoted-120')],
    ['Claude Code was killed', recorded('killed-100'), PROCESSES.shellLeft]
]
export const ONLY_A_SHELL: (typeof NO_AGENT_RUNS)[number] = ['only a background shell runs', SHELL_ONLY]
/** The waiting row is still drawn, and no Claude Code of this Mac can be seen in front. */
export const NOT_KNOWN: Array<[what: string, processes: string | null, remote?: boolean]> = [
    ['only its shell is left', PROCESSES.shellLeft],
    ['it runs inside tmux', PROCESSES.tmux],
    ['`ps` fails', null],
    ['the session runs on another Mac', PROCESSES.claude, true]
]

const LONG_REST_MS = 5000
const homes: string[] = []
process.once('exit', () => { for (const home of homes) rmSync(home, { recursive: true, force: true }) })

export async function claudePane(over: Partial<ControlApiDeps> = {}, cols = 40, rows = 9) {
    Object.assign(ps, { out: PROCESSES.claude, held: undefined, looks: 0 })
    const home = mkdtempSync(join(tmpdir(), 'claude-pane-'))
    homes.push(home)
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'test', path: home, sessions: [{ id: 'lead', name: 'lead' }] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols, rows }), hasTerminal: () => true } as never)
    const manager = new TerminalManager()
    const inside = manager as unknown as { terminals: Map<string, object>; remotePtys: Map<string, object> }
    const killed: string[] = []
    const written: string[] = []
    const service = new ControlApiService({
        store, mirror, broadcast() {}, hookStatus: () => null, checklists: new ChecklistStore(store as never),
        relations: { recordOpened() {}, forget() {}, list: () => [] },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, showsLiveScreen: () => true,
            hasChildProcess: async () => ps.out !== PROCESSES.shellLeft, foregroundProgram: async () => (ps.out === PROCESSES.shellLeft ? null : '200'), personTypedSince: () => false,
            writeInput: (_id: string, text: string) => { written.push(text); return true },
            killTerminal: (id: string) => killed.push(id), forgetSession() {},
            claudeInFront: (id: string) => manager.claudeInFront(id), inputMark: (id: string) => manager.inputMark(id)
        },
        ...over
    } as unknown as ControlApiDeps)
    const clock = mirror as unknown as { now: () => number }
    return {
        service, store, manager, killed, written, home,
        session: (id: string): TerminalSession | undefined => (data.workspaces as Workspace[])[0].sessions.find((s) => s.id === id),
        patch: (id: string, change: Partial<TerminalSession>): void => {
            data.workspaces = (data.workspaces as Workspace[]).map((w) => ({ ...w, sessions: w.sessions.map((s) => (s.id === id ? { ...s, ...change } : s)) }))
        },
        start: (id: string, remote = false): void => {
            events.emit('created', id, cols, rows)
            inside.terminals.set(id, { pid: 100 })
            if (remote) inside.remotePtys.set(id, {})
        },
        /** Drawn a while ago, so that it counts as at rest; `now` for what is drawn this moment. */
        show: async (id: string, screen: string[], when: 'a while ago' | 'now' = 'a while ago'): Promise<void> => {
            clock.now = when === 'now' ? Date.now : () => Date.now() - LONG_REST_MS
            events.emit('output', id, `\x1b[2J\x1b[H${screen.join('\r\n')}`)
            await mirror.flush(id)
        }
    }
}

/** Holds the next answer of `ps` until released; `asked` once it was asked for. */
export function holdPs(): { asked: () => Promise<void>; release: () => void } {
    let release = (): void => {}
    ps.held = new Promise((resolve) => { release = resolve })
    const before = ps.looks
    return {
        asked: async () => { for (let i = 0; i < 100 && ps.looks === before; i++) await new Promise((resolve) => setTimeout(resolve, 10)) },
        release: () => release()
    }
}
