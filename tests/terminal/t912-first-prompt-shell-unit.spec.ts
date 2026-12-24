import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import Module from 'node:module'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { AgentProcess } from '../../src/main/CodexSessionLocator'

let rows: AgentProcess[] = []
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => {}, on: () => {} }, BrowserWindow: { getAllWindows: () => [] } }
    const loaded = realLoad.call(this, request, parent, isMain)
    return request === './CodexSessionLocator' ? { ...(loaded as object), readAgentProcesses: async () => rows } : loaded
}
// its own copy: another spec in this worker may have loaded one that reads the real process list, or may load one after
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
moduleWithLoad._load = realLoad

/**
 * T912 — an agent that did not start, or ended, leaves its shell in front (t300: 77 of 216 lines ran as shell commands,
 * 75 answered as sent). A new session's first prompt, a loop's prompt and `/input` with requireAgent ask before the text
 * and before Enter; a plain `/input` still types commands into a shell.
 */
const LONG_AGO = { shellSince: 0 }
const AGENT = '42:10'
const TEXT = 'touch /tmp/x'
type Front = string | { shellSince: number } | null

/** A service over one terminal; `front` answers who is in front, given what was written so far. */
function harness(front: (writes: string[]) => Front, session: object = {}) {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude', ...session }] }] }
    const writes: string[] = []
    const asked: Array<string | undefined> = []
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
            foregroundProgram: async () => (typeof front(writes) === 'object' && front(writes) ? null : '42'),
            foregroundBotProcess: async (_id: string, command?: string) => { asked.push(command); return front(writes) },
            writeInput(_id: string, value: string) { writes.push(value) }
        },
        // any other question about the screen: no
        mirror: new Proxy({
            attach() {}, flush: async () => {}, lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }),
            inputBox: () => ({ typed: writes.at(-1) === '\r' ? '' : writes.join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
    return { service, writes, asked }
}

const afterText = (writes: string[]): Front => (writes.length ? LONG_AGO : AGENT)
const afterEnter = (writes: string[]): Front => (writes.includes('\r') ? LONG_AGO : AGENT)

test('T912 a new agent session: no text into a shell, no Enter after the agent ends, and the opened session comes back', async () => {
    await Promise.all(([[() => LONG_AGO, [], false], [afterText, [TEXT], true], [afterEnter, [TEXT, '\r'], true]] as const).map(async ([front, typed, written]) => {
        const { service, writes } = harness(front)
        const opened = await service.openSession({ path: '/', command: 'claude', prompt: TEXT, client: 'test' })
        expect(writes).toEqual(typed)
        expect(opened).toMatchObject({ promptSent: false, promptRefused: { status: 409, code: 'no_foreground', written } })
        expect(opened.session.id).toBeTruthy()
    }))
})

test('T912 a new session whose agent stays, or whose command is not an agent, is typed into as before', async () => {
    await Promise.all(([['claude', () => AGENT], ['claude', () => null], ['npm run dev', () => LONG_AGO], ['zsh', () => LONG_AGO]] as const).map(async ([command, front]) => {
        const { service, writes } = harness(front)
        expect(await service.openSession({ path: '/', command, prompt: TEXT, client: 'test' }), command).toMatchObject({ promptSent: true })
        expect(writes).toEqual([TEXT, '\r'])
    }))
})

test('T912 a loop: «ended» with nothing typed, «lost» once the text went in, and never a sent prompt', async () => {
    for (const [front, typed, result] of [[() => LONG_AGO, [], 'ended'], [afterText, [TEXT], 'lost'], [afterEnter, [TEXT, '\r'], 'lost'], [() => null, [TEXT, '\r'], 'submitted']] as const) {
        const { service, writes } = harness(front)
        expect(await service.typeIntoLoop('loop', TEXT, 'claude')).toBe(result)
        expect(writes).toEqual(typed)
    }
})

test('T912 /input asks only for requireAgent, and then a lone key too', async () => {
    const plain = harness(() => LONG_AGO)
    await plain.service.sendInput('s', { text: TEXT })
    expect(plain.writes).toEqual([TEXT, '\r'])
    expect(plain.asked).toEqual([])
    for (const input of [{ text: TEXT }, { keys: ['enter'] }]) {
        const guarded = harness(() => LONG_AGO)
        await expect(guarded.service.sendInput('s', { ...input, requireForeground: 'not-shell' })).rejects.toMatchObject({ code: 'no_foreground', details: { written: false } })
        expect(guarded.writes).toEqual([])
        // a session whose own command is a shell has no agent either: its command is not passed as an excuse
        expect(guarded.asked[0]).toBeUndefined()
    }
})

test('T912 a session on another machine: the shell this Mac sees is the script that keeps its connection up', async () => {
    const { service, writes } = harness(() => LONG_AGO, { remote: { host: 'mini' } })
    await service.sendInput('s', { text: TEXT, requireForeground: 'not-shell' })
    expect(writes).toEqual([TEXT, '\r'])
    await expect(service.sendInput('s', { text: TEXT, requireForeground: true }), 'a webhook still needs to see its bot').rejects.toMatchObject({ code: 'no_foreground' })
})

test('T912 a command that runs its agent through a shell is guarded like the agent; a plain shell is not', async () => {
    await Promise.all(['zsh -ic /x/claude', '/bin/sh /x/bot', 'bash -l run.sh'].map(async (command) => {
        const { service, writes } = harness(() => LONG_AGO)
        expect(await service.openSession({ path: '/', command, prompt: TEXT, client: 'test' }), command).toMatchObject({ promptSent: false, promptRefused: { code: 'no_foreground', written: false } })
        expect(writes).toEqual([])
    }))
    const { service, writes } = harness(() => LONG_AGO)
    expect(await service.openSession({ path: '/', command: 'bash -il', prompt: TEXT, client: 'test' })).toMatchObject({ promptSent: true })
    expect(writes).toEqual([TEXT, '\r'])
})

test("T912 the terminal's own shell in front means the command has ended, whatever the command", async () => {
    const terminals = new TerminalManager()
    ;(terminals as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid: 100 })
    const inFront = (pid: number, argv = ''): void => {
        rows = [{ pid: 100, ppid: 1, pgid: 100, tpgid: pid, startedAt: 1, command: 'zsh', argv: '-zsh' }]
        if (pid !== 100) rows.push({ pid, ppid: 100, pgid: pid, tpgid: pid, startedAt: 2, command: argv.split(' ')[0], argv })
    }
    for (const command of ['claude', '/x/bot', 'zsh -ic /x/claude', '/bin/sh /x/bot', 'zsh']) {
        inFront(100)
        expect(await terminals.foregroundBotProcess('s', command), command).toEqual({ shellSince: 1 })
    }
    for (const [command, argv] of [['zsh -ic /x/claude', 'zsh -ic /x/claude'], ['/bin/sh /x/bot', '/bin/sh /x/bot'], ['zsh', 'zsh'], ['bash -il', 'bash -il']]) {
        inFront(200, argv)
        expect(await terminals.foregroundBotProcess('s', command), `${command} still runs`).toBeNull()
    }
    inFront(200, '/x/claude')
    expect(await terminals.foregroundBotProcess('s', 'zsh -ic /x/claude')).toBe('200:2')
})

test('T912 an agent inside `( agent; more )` still runs; a shell started beside a leftover program does not hide it', async () => {
    const terminals = new TerminalManager()
    ;(terminals as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid: 100 })
    // [parent, argv] of each process in the front group, as macOS ps showed them; the first one leads it
    const front = async (...group: Array<[number, string]>) => {
        rows = [[100, 1, 100, '-zsh'], [150, 100, 150, 'bash -i'], ...group.map(([ppid, argv], i) => [200 + i, ppid, 200, argv])]
            .map(([pid, ppid, pgid, argv]) => ({ pid, ppid, pgid, tpgid: 200, startedAt: 2, command: String(argv).split(' ')[0], argv }) as AgentProcess)
        return terminals.foregroundBotProcess('s', 'osub')
    }
    expect(await front([100, '-zsh'], [200, 'opencode']), '( cd /; opencode; echo )').toBeNull()
    expect(await front([100, '-zsh'], [200, 'opencode'], [100, 'cat']), '{ opencode; echo; } | cat').toBeNull()
    expect(await front([100, '-zsh'], [200, '/bin/sh /x/bot.sh']), '( /bin/sh bot.sh; echo )').toBeNull()
    expect(await front([150, 'bash -i'], [200, 'opencode']), 'the same inside a nested bash').toBeNull()
    expect(await front([100, '-zsh'], [200, 'claude']), '( claude; echo )').toBe('201:2')

    const shell = { shellSince: 2 }
    expect(await front([100, 'bash -i']), 'nested bash').toEqual(shell)
    expect(await front([150, 'bash -i']), 'bash -i inside bash -i').toEqual(shell)
    expect(await front([100, '-zsh']), 'the copy alone').toEqual(shell)
    expect(await front([100, 'bash -i'], [200, '/bin/sleep 60']), 'a wrapper left a program, then exec bash -i').toEqual(shell)
    expect(await front([100, 'zsh -i'], [200, 'caffeinate']), '( caffeinate & exec zsh -i )').toEqual(shell)
    // the same argv as the parent shell, and what the ended agent left is launchd's child
    expect(await front([100, '-zsh'], [1, 'mcp-server']), 'an agent left its server, then exec the same shell').toEqual(shell)
    expect(await front([150, 'bash -i'], [1, 'mcp-server']), 'the same inside a nested bash').toEqual(shell)
    expect(await front([100, '-zsh'], [1, 'sh -c mcp-server'], [201, 'mcp-server']), 'a server started through npx').toEqual(shell)
    expect(await front([100, '-zsh'], [200, 'opencode'], [1, 'mcp-server']), 'an earlier server beside a running agent').toBeNull()
    expect(await front([100, '-zsh'], [100, '-zsh'], [201, 'opencode']), '{ read x; } | { opencode; echo; }').toBeNull()
})
