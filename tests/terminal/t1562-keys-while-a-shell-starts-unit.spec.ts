import { test, expect } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import path from 'path'
import ts from 'typescript'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'

/**
 * T1562 (unit) — keys typed right after the Enter that starts a new shell in the place of a lost one: they reach that shell,
 * once and in order, however long it takes to start and wherever it ends up; and no other terminal.
 */

interface Pty {
    where: 'daemon' | 'app' | 'other Mac'
    got: string[]
    end(how: object): void
}
const ptys: Pty[] = []
const said: string[] = []
function standIn(where: Pty['where']) {
    const got: string[] = []
    let exit: (how: object) => void = () => undefined
    ptys.push({ where, got, end: (how) => exit(how) })
    return {
        ...(where === 'app' ? {} : { owner: 'daemon', gen: `g${ptys.length}`, writable: true, attached: true, confirmAttached: () => undefined }),
        pid: ptys.length, write: (data: string) => void got.push(data), resize: () => undefined, kill: () => undefined,
        onData: () => undefined, onExit: (listener: typeof exit) => { exit = listener }
    }
}

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return { spawn: () => standIn('app') }
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
// its own copy: another spec in this worker may have loaded one bound to another node-pty
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
/* eslint-disable @typescript-eslint/no-require-imports */
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
/* eslint-enable @typescript-eslint/no-require-imports */
delete require.cache[MANAGER]
moduleWithLoad._load = realLoad

const ID = 's'
const log = console.log
const warn = console.warn
test.beforeEach(() => {
    ptys.length = said.length = 0
    console.log = console.warn = () => undefined
})
test.afterEach(() => { Object.assign(console, { log, warn }) })

const refusal = (how: object): Error => Object.assign(new Error('refused'), how)

/** A session whose shell went down with the terminal host, and whose history takes its time to be laid down. */
function lost({ keep = true, spawn = async (): Promise<unknown> => standIn('daemon'), attach = async (): Promise<unknown> => null } = {}) {
    const manager = new TerminalManager() as any
    let laidDown = (): void => undefined
    const history = new Promise<void>((resolve) => { laidDown = resolve })
    manager.setHistoryProvider({ prepare: () => history, snapshot: async () => null, clear: () => undefined, adopt: async () => undefined })
    Object.assign(manager, {
        daemon: { spawn, attach, ensure: async () => undefined, forget: () => undefined, clearAbandoned: () => undefined, abandonedIds: () => new Set(), detach: () => undefined },
        daemonSpawnsNew: keep, adoptable: Promise.resolve(new Map())
    })
    manager.events.on('output', (_id: string, data: string) => said.push(data))
    manager.openedIn.set(ID, { cwd: '/' })
    manager.registerPty(ID, standIn('daemon'), 80, 24, false)
    ptys[0].end({ exitCode: -1, hostLost: true })
    expect(manager.awaitsNewShell(ID)).toBe(true)
    const type = (...keys: string[]): void => keys.forEach((key) => manager.writeInput(ID, key))
    const started = async (): Promise<void> => {
        laidDown()
        await manager.spawning.get(ID)
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return { manager, type, started }
}
const nothingLeft = (manager: any): void => expect([manager.daemonStartInput.size, manager.cancelledStarts.size, manager.spawning.size]).toEqual([0, 0, 0])

for (const [what, options, where] of [
    ['in the terminal host', {}, 'daemon'],
    ['in the app, the switch being off', { keep: false }, 'app'],
    ['in the app, the host not answering', { spawn: async () => { throw refusal({}) } }, 'app'],
    ['in the app, the host lost again meanwhile', { spawn: async () => { throw refusal({ reason: 'disconnected' }) }, attach: async () => { throw refusal({}) } }, 'app'],
    ['in the host, which had started it already', { spawn: async () => { throw refusal({ running: true }) }, attach: async () => ({ pty: standIn('daemon'), attach: { snapshot: '', cols: 80, rows: 24, exited: null } }) }, 'daemon']
] as [string, Parameters<typeof lost>[0], Pty['where']][]) {
    test(`T1562 the shell starts ${what}: it gets the keys once, in order, without the Enter that started it`, async () => {
        const { manager, type, started } = lost(options)
        type('x', '\r', 'l', 's\r')
        manager.writeToTerminal(ID, 'raw\r')
        type('after')
        await started()
        type('late')
        expect(ptys.map((pty) => pty.where)).toEqual(['daemon', where])
        expect(ptys[1].got).toEqual(['l', 's\r', 'raw\r', 'after', 'late'])
        expect(ptys[0].got).toEqual([])
        nothingLeft(manager)
    })
}

test('T1562 also the keys typed while the host is asked, before and after it refused', async () => {
    let refuse = (): void => undefined
    let gone = (): void => undefined
    const { manager, type, started } = lost({
        spawn: () => new Promise((_, reject) => { refuse = () => reject(refusal({ reason: 'disconnected' })) }),
        attach: () => new Promise((_, reject) => { gone = () => reject(refusal({})) })
    })
    const [asked, taken] = [refuse, gone]
    type('\r', 'one')
    const all = started()
    await expect.poll(() => refuse !== asked).toBe(true)
    type('two')
    refuse()
    await expect.poll(() => gone !== taken).toBe(true)
    type('three')
    gone()
    await all
    expect(ptys.at(-1)).toMatchObject({ where: 'app', got: ['one', 'two', 'three'] })
    nothingLeft(manager)
})

test('T1562 closed meanwhile: no shell starts, and the next one under that id gets nothing of it', async () => {
    for (const keep of [true, false]) {
        ptys.length = 0
        const { manager, type, started } = lost({ keep })
        type('\r', 'rm x\r')
        manager.killTerminal(ID)
        type('more\r')
        await started()
        expect(ptys).toHaveLength(1)
        nothingLeft(manager)
        await manager.startUnseen(ID, '/')
        expect(ptys.map((pty) => pty.got)).toEqual([[], []])
        nothingLeft(manager)
    }
})

test('T1562 lost once more: what was typed went to the shell of then, and the next one starts with nothing', async () => {
    const { manager, type, started } = lost()
    type('\r', 'one\r')
    await started()
    ptys[1].end({ exitCode: -1, hostLost: true })
    type('into nothing')
    type('\r', 'two')
    await started()
    expect(ptys.map((pty) => pty.got)).toEqual([[], ['one\r'], ['two']])
    nothingLeft(manager)
})

test('T1562 what an app writes for an agent waits for no shell', async () => {
    const { manager, type, started } = lost()
    type('\r', 'ls\r')
    expect(manager.writeInput(ID, 'words for the agent', 'control')).toBe(false)
    const entry = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    const line = /^ {4}(writeInput: \(id, data\) => .*),$/m.exec(entry)![1]
    const chat = new Function('terminalManager', `return { ${ts.transpile(line).trim().replace(/;$/, '')} }.writeInput`) as (manager: unknown) => (id: string, data: string) => boolean
    expect(chat(manager)(ID, 'words from the Chat')).toBe(false)
    await started()
    expect(ptys[1].got).toEqual(['ls\r'])
    expect(chat(manager)(ID, 'words from the Chat')).toBe(true)
    expect(ptys[1].got).toEqual(['ls\r', 'words from the Chat'])
})

/** A review sent from a diff goes as a message of the Chat does: the real Chat and the real typing path. */
function sendReview(manager: any): (text: string) => Promise<{ status: string }> {
    const mirror = new TerminalMirror(manager)
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/', sessions: [{ id: ID, name: 'S' }] }] : undefined), set: () => undefined },
        terminals: manager, mirror, broadcast: () => undefined, hookStatus: () => null, relations: quiet, noteApiInput: () => undefined
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ cwd: '/', cliToolName: 'agy' }), mirror, reader: quiet, onChange: () => undefined, agentProcess: async () => '42',
        hasTerminal: (id: string) => manager.hasTerminal(id), awaitsNewShell: (id: string) => manager.awaitsNewShell(id), attachedPty: (id: string) => manager.attachedPty(id),
        writeInput: (id: string, data: string) => manager.writeInput(id, data),
        type: (id: string, text: string, allowed: undefined, agent: string | undefined, options: object) => api.typeForChat(id, text, allowed, agent, options)
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    return (text) => chat.send(ID, text)
}

test('T1562 a review sent from a diff: said to be sent only when a running terminal took it, and it starts no shell', async () => {
    const review = 'In a.ts:\nwhy?'
    const { manager, type, started } = lost()
    manager.foregroundReader = async () => 'program'
    const send = sendReview(manager)
    expect(await send(review)).toMatchObject({ status: 'rejected' })
    expect([ptys.length, manager.awaitsNewShell(ID)]).toEqual([1, true])
    type('\r')
    expect(await send(review)).toMatchObject({ status: 'rejected' })
    await started()
    expect(ptys[1].got).toEqual([])
    expect(await send(review)).toEqual({ status: 'sent' })
    const taken = [...ptys[1].got]
    expect(taken.at(-1)).toBe('\r')
    expect(taken.join('')).toContain('why?')
    const pty = manager.terminals.get(ID)
    pty.writable = false
    expect(await send(review)).toMatchObject({ status: 'rejected' })
    pty.writable = true
    ptys[1].end({ exitCode: 0 })
    expect(await send(review)).toMatchObject({ status: 'rejected' })
    expect(ptys.map(({ got }) => got)).toEqual([[], taken])
})

test('T1562 what the program that ended had the view report does not come before the words', async () => {
    const { type, started } = lost()
    type('\r', '\x1b[I', '\x1b[<35;10;5M', '\x1b[<0;10;5M', '\x1b[<0;10;5m', '\x1b[M !!', '\x1b[0;10;5M', '\x1b[?1;2c', '\x1b[O')
    type('l', '\x1b[A', '\x1b[1;5C', '\x1b', '\x1b[200~s\x1b[201~', '\x1bf')
    await started()
    expect(ptys[1].got).toEqual(['l', '\x1b[A', '\x1b[1;5C', '\x1b', '\x1b[200~s\x1b[201~', '\x1bf'])
})

test('T1562 another Mac: keys typed before its answer go nowhere, as before', async () => {
    const { manager, type, started } = lost()
    manager.remotePtys.set(ID, 'mini')
    manager.setRemoteDaemons({ route: () => ({ target: 'mini' }), client: () => ({ attach: async () => null, spawn: async () => standIn('other Mac') }) })
    type('\r', 'typed too early\r')
    await started()
    type('now')
    expect(ptys.map(({ where, got }) => [where, got])).toEqual([['daemon', []], ['other Mac', ['now']]])
    nothingLeft(manager)
})

test('T1562 the history is laid down at once when nothing is left to draw, and the keys wait when there is', async () => {
    const { manager, type, started } = lost()
    const mirror = new TerminalMirror(manager) as any
    manager.events.emit('created', ID, 80, 24)
    manager.events.emit('output', ID, 'history')
    await mirror.flush(ID)
    const flush = mirror.flush.bind(mirror)
    let flushed = 0
    mirror.flush = (id: string) => (flushed++, flush(id))
    expect(await mirror.startOver(ID)).toBe(false)
    expect(flushed).toBe(0)
    // a copy still being laid down may bring a lost step with it
    const taken = mirror.adopt(ID, { cols: 80, rows: 24 }, 'history', null, 'text')
    await mirror.startOver(ID)
    await taken
    expect([flushed, mirror.isBehind(ID)]).toEqual([1, false])
    flushed = 0

    manager.setHistoryProvider({ prepare: async () => void (await mirror.startOver(ID)), snapshot: async () => null, clear: () => undefined })
    manager.events.emit('output', ID, 'more')
    type('\r', 'ls\r')
    await started()
    expect(flushed).toBe(1)
    expect(ptys[1].got).toEqual(['ls\r'])
})
