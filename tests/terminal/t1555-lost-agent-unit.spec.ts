import { expect, test } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import { BotService, botSessionsIn } from '../../src/main/BotService'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1555 (unit) — after Enter over the API brought a shell back where an agent was, words meant for that agent do not run in
 * the shell, and a bot still comes back by itself. The real TerminalManager, TerminalMirror, client recovery,
 * ControlApiService, BotService and ChecklistStore; the daemon's answers and what is in front (`ps`) are doubles.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const { TerminalManager, TerminalMirror } = (() => {
    const real = loader._load
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        loader._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return real.call(this, request, parent, isMain)
        }
        return {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            ...(require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')),
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            ...(require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror'))
        }
    } finally {
        loader._load = real
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

const ID = 's'
const CONVERSATION = '00000000-0000-4000-8000-000000001555'
const AGENT = { initialCommand: 'claude', cliToolName: 'claude', cliSessionId: CONVERSATION }
const WORDS = 'fix it; touch /tmp/x'
type Front = 'agent' | 'shell' | 'unknown'

async function lost(session: Partial<TerminalSession>, folder = os.tmpdir()) {
    let generation = 'daemon-1'
    let made = 0
    let unheard = false
    const ptys = new Map<string, { gen: string; pid: number }>()
    const typed: string[] = []
    const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' }) as any
    client.features = ['host-sessions', 'foreign', 'mouse-encoding']
    client.daemon = { generation, pid: 1 }
    client.closeConnection = () => { client.daemon = null }
    Object.defineProperty(client, 'connected', { get: () => client.daemon !== null })
    client.connectExisting = client.ensure = client.connectOrReclaim = async () => {
        if (unheard) throw Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })
        client.daemon ??= { generation, pid: 1 }
    }
    client.abandonedIds = () => new Set()
    client.request = async (m: any) => {
        if (m.t === 'list') return { ok: true, terminals: [...ptys].map(([id, pty]) => ({ exited: false, id, ...pty, cols: 80, rows: 24 })) }
        if (m.t === 'spawn') {
            if (ptys.has(m.id)) return { ok: false, error: `terminal ${m.id} is already running` }
            ptys.set(m.id, { gen: m.gen, pid: 100 + ++made })
            return { ok: true, pid: 100 + made }
        }
        const held = ptys.get(m.id)
        return held ? { ok: true, attach: { id: m.id, ...held, cols: 80, rows: 24, snapshot: '' } } : { ok: false, error: 'unknown_terminal' }
    }
    client.send = (m: any) => {
        if (!client.connected) return false
        if (m.t === 'input' && ptys.get(m.id)?.gen === m.gen) typed.push(m.data)
        if (m.t === 'kill' && ptys.get(m.id)?.gen === m.gen) ptys.delete(m.id)
        return true
    }

    const terminals = new TerminalManager() as any
    const mirror = new TerminalMirror(terminals)
    terminals.setHistoryProvider({
        prepare: async () => {}, snapshot: async () => null, clear() {},
        adopt: (id: string, shown: { data: string; cols: number; rows: number; title: string | null }) => mirror.adopt(id, shown, shown.data, shown.title)
    })
    terminals.hasChildProcess = async () => true
    terminals.setPtyDaemon(client, { spawnNew: true })
    let front: Front = 'agent'
    terminals.foregroundBotProcess = async () => (front === 'agent' ? '1:1' : front === 'shell' ? { shellSince: 0 } : null)
    terminals.foregroundProgram = async () => (front === 'shell' ? null : '1')

    const kept: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: folder, sessions: [{ id: ID, name: 'work', cwd: folder, ...session }] }] }
    const store = { get: (key: string) => structuredClone(kept[key]), set: (key: string, value: unknown) => void (kept[key] = value) }
    const checklists = new ChecklistStore(store as never)
    let aliases: Promise<void> = Promise.resolve()
    const service = new ControlApiService({
        store, terminals, mirror, checklists, hookStatus: () => null, broadcast() {}, aliasesReady: () => aliases,
        resolveAlias: (word: string) => (word === 'cldy' ? 'claude --dangerously-skip-permissions' : undefined),
        relations: { forget() {}, recordOpened() {}, inherit: () => 0 }, onSessionForgotten() {}
    } as unknown as ControlApiDeps)
    await terminals.attachView(ID, folder, 80, 24)

    /** The connection drops: to another daemon with none of the shells, or with this one out of reach for a while. */
    const drop = async (what: 'daemon died' | 'out of reach'): Promise<void> => {
        const [ours, before] = [[...client.ptys.values()], client.daemon.generation]
        if (what === 'daemon died') {
            generation = 'daemon-2'
            ptys.clear()
            front = 'shell'
        } else unheard = true
        client.daemon = null
        client.ptys.clear()
        await client.recover(ours, before)
        unheard = false
        expect(terminals.awaitsNewShell(ID)).toBe(true)
    }
    const send = (input: SendInputInput) => service.sendInput(ID, { ...input, mayStartShell: true })
    const refused = (input: SendInputInput): Promise<string> => send(input).then(() => 'taken', (error: { code: string }) => error.code)
    return {
        service, terminals, mirror, checklists, typed, drop, send, refused, ptys, folder,
        workspaces: () => kept.workspaces as Workspace[],
        enter: () => send({ keys: ['enter'], client: 'lead' }),
        setFront: (next: Front) => { front = next },
        slowAliases: () => { let ready = (): void => {}; aliases = new Promise((resolve) => { ready = resolve }); return ready }
    }
}

test("another session's words do not run in the shell that came back; the agent's command, force and Enter go in", async () => {
    const one = await lost(AGENT)
    await one.drop('daemon died')
    expect(await one.enter()).toMatchObject({ restarted: true, note: expect.stringContaining('not opened again') })
    for (const text of [WORDS, 'claude fix it\ntouch /tmp/x', 'claude fix it; touch /tmp/x', 'please run claude']) expect(await one.refused({ text, client: 'other' }), text).toBe('no_foreground')
    expect(await one.refused({ text: WORDS, submit: false })).toBe('no_foreground')
    expect(one.typed).toEqual([])
    expect(await one.refused({ keys: ['enter'] })).toBe('taken')
    expect(await one.refused({ text: 'git status', force: true })).toBe('taken')
    expect(await one.refused({ text: `claude --resume ${CONVERSATION}` })).toBe('taken')
    expect(one.typed.join('')).toBe(`\rgit status\rclaude --resume ${CONVERSATION}\r`)
})

test("words that begin with an agent's name are not its start command when the shell would run more than that", async () => {
    const one = await lost(AGENT)
    await one.drop('daemon died')
    await one.enter()
    const words = [
        'claude 문서에서 `npm publish` 줄을 지워', 'claude 결과를 $(touch x) 로', 'claude 고쳐줘 & touch x', 'claude 고쳐줘 | sh', 'claude 고쳐줘 || touch x',
        'claude 고쳐줘 > notes.md', 'claude 고쳐줘 < notes.md', 'claude 고쳐줘; touch x', 'claude 고쳐줘\ntouch x', 'touch x'
    ]
    for (const text of words) expect.soft(await one.refused({ text, submit: false }), text).toBe('no_foreground')
    expect.soft(one.typed).toEqual([])
    one.typed.length = 0
    const commands = ['cd /w && claude --model opus', 'FOO=1 claude', 'cldy', `claude --resume ${CONVERSATION}`]
    for (const text of commands) expect(await one.refused({ text, submit: false }), text).toBe('taken')
    expect(one.typed).toEqual(commands)
    await expect(one.send({ text: words[0], submit: false })).rejects.toMatchObject({ message: expect.stringMatching(/backticks.*need force: true/) })
})

test('the shell that came back still waits for its agent after the connection alone was lost and came back', async () => {
    const one = await lost(AGENT)
    await one.drop('daemon died')
    await one.enter()
    await one.drop('out of reach')
    expect(await one.enter()).toMatchObject({ note: expect.stringContaining('still running') })
    expect(await one.refused({ text: WORDS, submit: false })).toBe('no_foreground')
    expect(one.typed).toEqual([])
    one.setFront('agent')
    expect(await one.refused({ text: 'go on', submit: false })).toBe('taken')
    expect(one.typed).toEqual(['go on'])
})

test('words are taken again once the agent is seen, and «cannot tell» lifts nothing', async () => {
    const one = await lost(AGENT)
    await one.drop('daemon died')
    await one.enter()
    one.setFront('unknown')
    expect(await one.refused({ text: 'first ', submit: false })).toBe('taken')
    one.setFront('shell')
    expect(await one.refused({ text: WORDS })).toBe('no_foreground')
    one.setFront('agent')
    expect(await one.refused({ text: 'second', submit: false })).toBe('taken')
    expect(one.typed).toEqual(['first ', 'second'])
})

test('words that come the moment the shell is there, or while the app still reads the aliases, do not run', async () => {
    const one = await lost(AGENT)
    await one.drop('daemon died')
    const ready = one.slowAliases()
    const answers: Array<Promise<string>> = []
    one.terminals.events.on('replaced', () => {
        answers.push(one.refused({ text: WORDS }))
        queueMicrotask(() => answers.push(one.refused({ text: WORDS })))
    })
    const enter = one.enter()
    answers.push(one.refused({ text: WORDS }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    ready()
    expect((await enter).restarted).toBe(true)
    expect(answers).toHaveLength(3)
    for (const answer of await Promise.all(answers)) expect(['no_foreground', 'host_lost', 'disconnected']).toContain(answer)
    expect(one.typed).toEqual([])
})

test("an answer to the session's checklist item is «failed» and can be sent again", async () => {
    const one = await lost(AGENT)
    const { checklist } = one.checklists.create({ title: 'T', client: 'x', items: [{ text: 'Pick', assignee: { kind: 'session', id: ID } }] as never })!
    const item = checklist.items[0].id
    await one.drop('daemon died')
    await one.enter()
    one.checklists.setItemWork(checklist.id, item, { status: 'needs_you', ask: { text: 'Which?' } } as never)
    one.checklists.answerItem(checklist.id, item, 'yes; touch /tmp/x', 'app')
    expect(await one.service.wakeAfterAnswer(checklist.id, item, 'app')).toMatchObject({ status: 'failed', resend: true })
    expect(one.typed).toEqual([])
})

test('an agent started by hand is known too; a plain shell takes words at once', async () => {
    const byHand = await lost({ cliToolName: 'codex' })
    await byHand.drop('daemon died')
    expect((await byHand.enter()).note).toContain('not opened again')
    expect(await byHand.refused({ text: WORDS })).toBe('no_foreground')
    const shell = await lost({})
    await shell.drop('daemon died')
    expect((await shell.enter()).note).toBeUndefined()
    expect(await shell.refused({ text: 'ls' })).toBe('taken')
})

test("a bot's session gets no shell: a job, an answer and a wake each go on with its conversation, as before", async () => {
    for (const why of ['autocron', 'answer', 'api'] as const) {
        const root = test.info().outputPath(why)
        const home = path.join(root, 'scout')
        fs.mkdirSync(home, { recursive: true })
        fs.writeFileSync(path.join(home, 'SOUL.md'), 'Scouts.\n')
        const one = await lost({ ...AGENT, bot: 'scout', role: 'lead' }, home)
        const opened: Array<{ command: string; prompt?: string }> = []
        const bots: BotService = new BotService({
            root: () => root, sessions: () => botSessionsIn(one.workspaces()), itemCounts: () => ({ open: 0, needsYou: 0 }),
            exited: (id: string) => one.mirror.hasExited(id),
            close: (id: string) => {
                bots.noteSession(one.workspaces()[0].sessions.find((session) => session.id === id) as never)
                one.service.closeSession(id)
            },
            resumeCommand: async (agent: string, id: string) => `${agent} --resume ${id}`,
            send: async (id: string, text: string, client: string, caller: string | undefined, guard: object) =>
                (await one.service.sendInput(id, { text, submit: true, client, caller, refuseDraft: true, botPreamble: true, ...guard })).submitted !== false,
            open: async (input: { command: string; prompt?: string }) => (opened.push(input), { sessionId: 'new', terminalStarted: true, promptSent: true })
        } as unknown as ConstructorParameters<typeof BotService>[0])
        await one.drop('daemon died')
        await expect(one.enter()).rejects.toMatchObject({ status: 409, code: 'host_lost', message: expect.stringContaining('/v1/bots/scout/open') })
        expect(one.ptys.size).toBe(0)
        expect(await bots.wake('scout', 'the morning job', why, { client: why }), why).toMatchObject({ promptSent: true })
        expect(opened, why).toEqual([expect.objectContaining({ command: expect.stringContaining(`--resume ${CONVERSATION}`), prompt: expect.stringContaining('the morning job') })])
        expect(one.typed).toEqual([])
    }
})

test('a shell that was only out of reach is not called a new one, and its agent takes words', async () => {
    const one = await lost(AGENT)
    await one.drop('out of reach')
    const answer = await one.enter()
    expect(answer).toMatchObject({ hostLost: false, note: expect.stringContaining('still running') })
    expect(answer.restarted).toBeUndefined()
    expect(await one.refused({ text: 'go on', submit: false })).toBe('taken')
    expect(one.typed).toEqual(['go on'])
})

test('the mark goes with the shell and with the session', async () => {
    const marks = (one: { service: ControlApiService }): number => (one.service as unknown as { withoutTheirAgent: Set<string> }).withoutTheirAgent.size
    const ended = await lost(AGENT)
    await ended.drop('daemon died')
    await ended.enter()
    expect(marks(ended)).toBe(1)
    ended.terminals.terminals.get(ID).emitExit({ exitCode: 0 })
    expect(marks(ended)).toBe(0)
    const closed = await lost(AGENT)
    await closed.drop('daemon died')
    await closed.enter()
    closed.service.closeSession(ID)
    expect(marks(closed)).toBe(0)
    const closedWhileLost = await lost(AGENT)
    await closedWhileLost.drop('daemon died')
    await closedWhileLost.enter()
    await closedWhileLost.drop('out of reach')
    closedWhileLost.service.closeSession(ID)
    expect(marks(closedWhileLost)).toBe(0)
})
