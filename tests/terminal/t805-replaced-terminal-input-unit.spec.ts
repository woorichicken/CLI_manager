import { expect, test } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import ts from 'typescript'
import { BotService, botSessionsIn } from '../../src/main/BotService'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { phoneQueueHooks } from '../../src/main/phone/phoneQueue'
import { readPrompt } from '../../src/main/promptScreen'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { RemoteBots } from '../../src/main/RemoteBots'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import { REMOTE_AGENT_STARTING } from '../../src/main/remoteResume'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { DEFAULT_CONTROL_API, type TerminalSession, type Workspace } from '../../src/shared/types'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

/**
 * T805 — a request belongs to the terminal its session had when it was received. A host that restarted between two looks
 * starts the session's shell again under the same id, and the Mac that shows it never closed it: input received before
 * another pty attached is not typed into that one, and who opened the work may not close it. The same pty attached to
 * again, however long the host was away, keeps both. A session's first terminal is waited for.
 *
 * The real TerminalManager, TerminalMirror, PtyDaemonClient recovery and ControlApiService; the daemon's answers and its
 * ptys are a double. node-pty and Electron are not loaded.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
const { TerminalManager, TerminalMirror } = (() => {
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        moduleWithLoad._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return realLoad.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
        return { TerminalManager, TerminalMirror }
    } finally {
        moduleWithLoad._load = realLoad
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

interface HostedPty { gen: string; pid: number; exited?: { exitCode: number } }
interface Write { gen: string; data: string }

/** One Mac's terminal daemon: which ptys run under which id, and what was typed into each. */
class Host {
    generation = 'daemon-1'
    readonly ptys = new Map<string, HostedPty>()
    readonly writes: Write[] = []
    /** Set: `list` gets no answer. */
    silent = false
    /** Set: nothing listens at the daemon's socket — it ended, or runs on without its socket name for a moment. */
    unheard = false
    /** What the shell shows: an attach brings it here. */
    screen = ''
    /** Set: an attach and a spawn wait for it. */
    slow: Promise<void> | null = null
    private made = 0

    start(id: string, gen = `shell-${this.made + 1}`): string {
        this.ptys.set(id, { gen, pid: 100 + ++this.made })
        return gen
    }

    /** The daemon is another one: its ptys are gone, and `id` runs in a new shell when the host's app restored it. */
    restart(id?: string): string | null {
        this.generation = 'daemon-2'
        this.ptys.clear()
        return id ? this.start(id) : null
    }

    typed(): string[] {
        return this.writes.map((w) => `${w.gen}:${w.data}`)
    }

    client(): PtyDaemonClient {
        const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' }) as any
        client.features = ['host-sessions', 'foreign', 'mouse-encoding']
        client.daemon = { generation: this.generation, pid: 1 }
        client.closeConnection = () => { client.daemon = null }
        Object.defineProperty(client, 'connected', { get: () => client.daemon !== null })
        client.connectExisting = client.ensure = client.connectOrReclaim = async () => {
            if (this.unheard) throw Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })
            if (!client.daemon) client.daemon = { generation: this.generation, pid: 1 }
        }
        client.abandonedIds = () => new Set()
        client.request = async (m: any) => {
            if (m.t === 'list') {
                return this.silent ? { ok: false, error: 'timeout' } : { ok: true, terminals: [...this.ptys].map(([id, p]) => ({ exited: false, id, ...p, cols: 80, rows: 24 })) }
            }
            await this.slow
            if (m.t === 'spawn') {
                if (this.ptys.has(m.id) && !this.ptys.get(m.id)!.exited) return { ok: false, error: `terminal ${m.id} is already running` }
                this.start(m.id, m.gen)
                return { ok: true, pid: this.ptys.get(m.id)!.pid }
            }
            const held = this.ptys.get(m.id)
            return held ? { ok: true, attach: { id: m.id, ...held, cols: 80, rows: 24, snapshot: this.screen } } : { ok: false, error: 'unknown_terminal' }
        }
        client.send = (m: any) => {
            if (!client.connected) return false
            const held = this.ptys.get(m.id)
            if (m.t === 'input' && held?.gen === m.gen) this.writes.push({ gen: m.gen, data: m.data })
            if (m.t === 'kill' && held?.gen === m.gen) this.ptys.delete(m.id)
            return true
        }
        return client
    }
}

/** `viewer`: another Mac's own session shown here · `remote`: this Mac's session on that host · `local`: here. */
type Kind = 'viewer' | 'remote' | 'local'

const SESSION = 's'
/** Long enough that Enter waits 1.5 s after it. */
const SLOW_TEXT = 'x'.repeat(70_000)
const refusedUnwritten = { status: 409, code: 'disconnected', details: { written: false } }
const notTaken = { status: 409, code: 'not_started', details: { written: false } }
const refusedHalfWay = { status: 409, code: 'disconnected', details: { written: true } }

function app(kind: Kind, host: Host, sessions: Partial<TerminalSession>[] = [{ id: SESSION, name: 'work' }], folder = os.tmpdir()) {
    const tm = new TerminalManager() as any
    const mirror = new TerminalMirror(tm)
    const client = host.client() as any
    tm.setHistoryProvider({
        prepare: async () => {}, snapshot: async () => null, clear() {},
        adopt: (id: string, shown: { data: string; cols: number; rows: number; title: string | null }) => mirror.adopt(id, shown, shown.data, shown.title)
    })
    tm.hasChildProcess = async () => true
    if (kind === 'local') tm.setPtyDaemon(client, { spawnNew: true })
    else {
        const route = { target: 'host', meta: { name: 'work', from: 'this Mac' }, ...(kind === 'viewer' ? { attachOnly: true as const } : {}) }
        tm.setRemoteDaemons({ client: () => client, route: () => route })
    }
    const state: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: folder, sessions }] }
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = value } },
        terminals: tm, mirror, hookStatus: () => null, relations: { forget() {}, recordOpened() {} },
        broadcast(_channel: string, event: { type?: string; sessionId?: string }) {
            if (event.type === 'opened' && event.sessionId) void tm.attachView(event.sessionId, os.tmpdir(), 80, 24)
        },
        onSessionForgotten: (id: string) => tm.endRemoteSession(id)
    } as unknown as ControlApiDeps)
    const pty = (): DaemonPty | undefined => tm.terminals.get(SESSION)
    const flush = mirror.flush.bind(mirror)
    const drop = (): (() => Promise<void>) => {
        const lost = [...client.ptys.values()]
        const generation = client.daemon.generation
        client.daemon = null
        client.ptys.clear()
        return () => client.recover(lost, generation)
    }
    return {
        tm, mirror, client, service, pty,
        workspaces: () => state.workspaces as Workspace[],
        sessions: () => (state.workspaces as Workspace[])[0].sessions,
        show: async () => {
            await tm.attachView(SESSION, os.tmpdir(), 80, 24)
            expect(tm.hasTerminal(SESSION)).toBe(true)
        },
        send: (input: Record<string, unknown>) => service.sendInput(SESSION, input as never).then(() => 'sent' as const, (error) => error),
        /** Input received now that waits at its first look at the screen until the answer is called. */
        hold: async (input: Record<string, unknown>) => {
            let release = (): void => {}
            const held = new Promise<void>((resolve) => { release = resolve })
            const reached = new Promise<void>((entered) => {
                mirror.flush = async (id: string) => {
                    entered()
                    await held
                    return flush(id)
                }
            })
            const answer = service.sendInput(SESSION, input as never).then(() => 'sent' as const, (error) => error)
            await reached
            mirror.flush = flush
            return () => {
                release()
                return answer
            }
        },
        /** The connection drops and nothing listens for a while: whether the shell still runs is not known. */
        lose: async () => {
            host.unheard = true
            const lost = [...client.ptys.values()]
            const generation = client.daemon.generation
            client.daemon = null
            client.ptys.clear()
            await client.recover(lost, generation)
            expect(tm.awaitsNewShell(SESSION)).toBe(true)
            host.unheard = false
        },
        /** The connection drops; it comes back when the answer is called, to the same daemon or to the one that took its place. */
        drop,
        reconnect: () => drop()(),
        enter: () => tm.writeInput(SESSION, '\r', 'direct')
    }
}

type App = ReturnType<typeof app>
const text = (value: string) => ({ text: value, submit: false })
const shell = (a: App) => () => a.pty()?.gen
const anotherThan = (first: string, a: App) => expect.poll(() => a.pty()?.gen ?? first).not.toBe(first)

async function shown(kind: Kind) {
    const host = new Host()
    if (kind === 'viewer') host.start(SESSION)
    const a = app(kind, host)
    await a.show()
    return { host, a, first: host.ptys.get(SESSION)!.gen }
}

/** Enter asked for the session's shell again; it is attached when the answer is called. */
async function starting(a: App, host: Host): Promise<() => void> {
    let answered = (): void => {}
    host.slow = new Promise<void>((resolve) => { answered = resolve })
    a.enter()
    await expect.poll(() => a.tm.daemonStartInput.has(SESSION)).toBe(true)
    return answered
}

/** How the terminal here becomes another one without the session ever closing. */
const replacements: { name: string; kind: Kind; replace: (a: App, host: Host) => Promise<unknown> }[] = [
    {
        name: 'the host\'s daemon was replaced, Enter connects to the shell it started again', kind: 'viewer',
        replace: async (a, host) => {
            host.restart(SESSION)
            await a.reconnect()
            expect(a.tm.awaitsNewShell(SESSION)).toBe(true)
            a.enter()
        }
    },
    {
        name: 'the same daemon runs another shell under the id, seen when the lost one is looked up', kind: 'viewer',
        replace: async (a, host) => {
            host.start(SESSION)
            a.pty()!['emitExit']({ exitCode: -1 })
        }
    },
    {
        name: 'the same daemon runs another shell under the id, seen on the attach after a gap', kind: 'viewer',
        replace: async (a, host) => {
            host.start(SESSION)
            await a.client.reattach(a.pty())
        }
    },
    {
        name: 'the host still lists the shell, and another one is there when it is attached to', kind: 'viewer',
        replace: async (a, host) => {
            const request = a.client.request
            a.client.request = async (m: { t: string }) => {
                if (m.t === 'attach') {
                    a.client.request = request
                    host.start(SESSION)
                }
                return request(m)
            }
            a.pty()!['emitExit']({ exitCode: -1 })
        }
    },
    {
        name: 'the host did not answer, Enter connects to another shell', kind: 'viewer',
        replace: async (a, host) => {
            host.silent = true
            a.pty()!['emitExit']({ exitCode: -1 })
            await expect.poll(() => a.mirror.hasExited(SESSION)).toBe(true)
            host.start(SESSION)
            a.enter()
        }
    },
    {
        name: 'this Mac\'s session on a host whose daemon was replaced, Enter starts a shell there', kind: 'remote',
        replace: async (a, host) => {
            host.restart()
            await a.reconnect()
            a.enter()
        }
    },
    {
        name: 'the host could not be reached, and another shell is there on Enter', kind: 'viewer',
        replace: async (a, host) => {
            await a.lose()
            host.start(SESSION)
            a.enter()
        }
    },
    {
        name: 'the daemon here could not be reached, its shell ended meanwhile, Enter starts one', kind: 'local',
        replace: async (a, host) => {
            await a.lose()
            host.ptys.delete(SESSION)
            a.enter()
        }
    },
    {
        name: 'a session here whose daemon was replaced, Enter starts a shell', kind: 'local',
        replace: async (a, host) => {
            host.restart()
            await a.reconnect()
            a.enter()
        }
    }
]

for (const { name, kind, replace } of replacements) {
    test(`T805 input received before is not typed into the new terminal: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await a.hold(text('old'))
        await replace(a, host)
        await anotherThan(first, a)
        const second = host.ptys.get(SESSION)!.gen
        expect(second).not.toBe(first)
        expect(await finish()).toMatchObject(refusedUnwritten)
        expect(host.typed()).toEqual([])
        expect(await a.send(text('fresh'))).toBe('sent')
        expect(host.typed()).toEqual([`${second}:fresh`])
    })

    test(`T805 the Enter of text already typed is not pressed in the new terminal: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const write = a.tm.writeInput.bind(a.tm)
        let replaced: Promise<unknown> | undefined
        a.tm.writeInput = (id: string, data: string, source: string) => {
            const written = write(id, data, source)
            if (data === SLOW_TEXT) replaced = replace(a, host)
            return written
        }
        const answer = a.send({ text: SLOW_TEXT })
        await expect.poll(() => replaced !== undefined).toBe(true)
        await replaced
        await anotherThan(first, a)
        expect(await answer).toMatchObject(refusedHalfWay)
        expect(host.writes).toEqual([{ gen: first, data: SLOW_TEXT }])
    })
}

/** `shown`, with the session as idle work that the running session `lead` opened. */
async function owned(kind: Kind) {
    const host = new Host()
    if (kind === 'viewer') for (const id of [SESSION, 'lead']) host.start(id)
    const a = app(kind, host, [{ id: 'lead', name: 'lead' }, { id: SESSION, name: 'work', role: 'work', aiControl: { client: 'lead', since: 1 } }])
    await a.tm.attachView('lead', os.tmpdir(), 80, 24)
    await a.show()
    a.service['recordOpened']('lead', SESSION)
    const close = (): unknown => {
        try { return a.service.closeOwnedWork(SESSION, 'lead') } catch (error) { return error }
    }
    return { host, a, close, first: host.ptys.get(SESSION)!.gen, openedBy: () => a.service.getSession(SESSION).openedBy }
}

for (const { name, kind, replace } of replacements) {
    test(`T805 who opened the work before may not close the new terminal: ${name}`, async () => {
        const { host, a, close, first, openedBy } = await owned(kind)
        expect(openedBy()).toBe('lead')
        await replace(a, host)
        await anotherThan(first, a)
        const second = host.ptys.get(SESSION)!.gen
        expect(second).not.toBe(first)
        expect(openedBy()).toBeNull()
        expect(close()).toMatchObject({ status: 409, code: 'unsafe_close' })
        expect(host.ptys.get(SESSION)?.gen).toBe(second)
    })
}

/** The same pty is there again: the input received before goes on. */
const returns: { name: string; kind: Kind; back: (a: App, host: Host) => Promise<unknown> }[] = [
    { name: 'the connection dropped and came back', kind: 'viewer', back: (a) => a.reconnect() },
    { name: 'the connection of a session here dropped and came back', kind: 'local', back: (a) => a.reconnect() },
    { name: 'attached again after a gap', kind: 'viewer', back: (a) => a.client.reattach(a.pty()) },
    { name: 'read as lost and found on the host', kind: 'viewer', back: async (a) => a.pty()!['emitExit']({ exitCode: -1 }) },
    {
        name: 'the host did not answer, and Enter connected to it', kind: 'viewer',
        back: async (a, host) => {
            host.silent = true
            a.pty()!['emitExit']({ exitCode: -1 })
            await expect.poll(() => a.mirror.hasExited(SESSION)).toBe(true)
            a.enter()
        }
    },
    ...(['viewer', 'local'] as const).map((kind) => ({
        name: `the daemon could not be reached, and Enter connected to it (${kind})`, kind,
        back: async (a: App) => {
            await a.lose()
            a.enter()
        }
    }))
]

for (const { name, kind, back } of returns) {
    test(`T805 control: input received before still goes into the same pty: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await a.hold(text('old'))
        await back(a, host)
        await expect.poll(() => a.tm.showsLiveScreen(SESSION)).toBe(true)
        expect(a.pty()!.gen).toBe(first)
        expect(await finish()).toBe('sent')
        expect(host.typed()).toEqual([`${first}:old`])
    })
}

for (const { name, kind, back } of returns) {
    test(`T805 control: who opened the work still closes it on the same pty: ${name}`, async () => {
        const { host, a, close, first, openedBy } = await owned(kind)
        await back(a, host)
        if (a.tm.awaitsNewShell('lead')) a.tm.writeInput('lead', '\r', 'direct')
        await expect.poll(() => a.tm.showsLiveScreen(SESSION) && a.tm.showsLiveScreen('lead') && !a.mirror.hasExited('lead')).toBe(true)
        expect(a.pty()!.gen).toBe(first)
        expect(openedBy()).toBe('lead')
        await expect.poll(close, { timeout: 10_000 }).toEqual({ ok: true })
        expect(a.sessions().map((session) => session.id)).toEqual(['lead'])
    })
}

test('T805 control: the next app takes over the pty, and input received before a view opened goes into it', async () => {
    const { host, a, first } = await shown('viewer')
    a.client.closeConnection()
    const next = app('viewer', host)
    const early = next.send(text('early'))
    await next.show()
    expect(await early).toBe('sent')
    expect(host.typed()).toEqual([`${first}:early`])
})

test('T805 a shell started before it is known what became of the last one gets the keys typed meanwhile, not the input from before', async () => {
    const { host, a, first } = await shown('local')
    const finishOld = await a.hold(text('old'))
    await a.lose()
    host.ptys.delete(SESSION)
    const answered = await starting(a, host)
    expect(await finishOld()).toMatchObject(notTaken)
    a.tm.writeInput(SESSION, 'typed', 'direct')
    answered()
    await expect.poll(shell(a)).toBeTruthy()
    expect(a.pty()!.gen).not.toBe(first)
    expect(host.typed()).toEqual([`${a.pty()!.gen}:typed`])
})

/** The last terminal is over or out of reach, and the next one is on its way (an attach or a spawn waits for its answer). */
const between: { name: string; kinds: Kind[]; next: (a: App, host: Host, kind: Kind) => Promise<unknown> }[] = [
    {
        name: 'the daemon was replaced', kinds: ['viewer', 'remote', 'local'],
        next: async (a, host, kind) => {
            host.restart(kind === 'viewer' ? SESSION : undefined)
            await a.reconnect()
            a.enter()
        }
    },
    {
        name: 'nothing listened, then a new daemon answered', kinds: ['local'],
        next: async (a, host) => {
            await a.lose()
            host.restart()
            await a.client.ensure()
            a.enter()
        }
    },
    ...[
        { name: 'the host no longer lists the shell', answer: (host: Host) => { host.ptys.delete(SESSION) } },
        { name: 'the host lists the shell as ended', answer: (host: Host) => { host.ptys.get(SESSION)!.exited = { exitCode: 0 } } },
        { name: 'the host did not answer', answer: (host: Host) => { host.silent = true } }
    ].map(({ name, answer }) => ({
        name, kinds: ['viewer', 'remote'] as Kind[],
        next: async (a: App, host: Host) => {
            answer(host)
            a.pty()!['emitExit']({ exitCode: -1 })
            await expect.poll(() => a.mirror.hasExited(SESSION)).toBe(true)
            host.start(SESSION)
            a.enter()
        }
    })),
    {
        name: 'the host lists another shell under the id', kinds: ['viewer', 'remote'],
        next: async (a, host) => {
            host.start(SESSION)
            a.pty()!['emitExit']({ exitCode: -1 })
        }
    }
]

for (const { name, kinds, next } of between) for (const kind of kinds) {
    test(`T805 input sent before the next terminal is attached is refused, and typed when sent again: ${name} (${kind})`, async () => {
        const { host, a, first } = await shown(kind)
        const finishOld = await a.hold(text('old'))
        let answered = (): void => {}
        host.slow = new Promise<void>((resolve) => { answered = resolve })
        await next(a, host, kind)
        await expect.poll(() => a.tm.hasTerminal(SESSION)).toBe(false)
        const sent = a.send(text('new'))
        answered()
        await expect.poll(shell(a)).toBeTruthy()
        const { gen } = a.pty()!
        expect(gen).not.toBe(first)
        expect(await finishOld()).toMatchObject(refusedUnwritten)
        expect(await sent).toMatchObject(refusedUnwritten)
        expect(host.typed()).toEqual([])
        expect(await a.send(text('again'))).toBe('sent')
        expect(host.typed()).toEqual([`${gen}:again`])
    })
}

for (const kind of ['viewer', 'remote'] as const) {
    test(`T805 input sent while the host lists a second shell is not typed into the third that attaches (${kind})`, async () => {
        const { host, a, first } = await shown(kind)
        let answered = (): void => {}
        host.slow = new Promise<void>((resolve) => { answered = resolve })
        const second = host.start(SESSION)
        a.pty()!['emitExit']({ exitCode: -1 })
        await expect.poll(() => a.tm.hasTerminal(SESSION)).toBe(false)
        const sent = a.send({ text: 'while the second ran' })
        host.ptys.get(SESSION)!.exited = { exitCode: 0 }
        if (kind === 'viewer') host.start(SESSION)
        answered()
        expect(await sent).toMatchObject(refusedUnwritten)
        expect([first, second]).not.toContain(a.pty()!.gen)
        expect(host.typed()).toEqual([])
    })
}

/** Sent behind input that was under way when the connection was lost; the same shell is attached again before its turn. */
async function sentWhileStartingAgain(input: Parameters<App['send']>[0]): Promise<{ sent: unknown; typed: string[]; first: unknown }> {
    const { host, a, first } = await shown('local')
    const finish = await a.hold(text('before'))
    const sent = a.send(input)
    await a.lose()
    const answered = await starting(a, host)
    expect(await finish()).toMatchObject(notTaken)
    expect(host.typed()).toEqual([])
    answered()
    return { sent: await sent, typed: host.typed(), first }
}

test('T805 control: text sent while the shell starts again is typed once the same one is attached, and what was under way before is not', async () => {
    const { sent, typed, first } = await sentWhileStartingAgain({ text: 'old' })
    expect(sent).toBe('sent')
    expect(typed).toEqual([`${first}:old`, `${first}:\r`])
})

test('T805 keys sent before the shell starts again were for the screen of then: refused, though the same shell is attached', async () => {
    const { sent, typed } = await sentWhileStartingAgain({ keys: ['up', 'enter'] })
    expect(sent).toMatchObject({ code: 'host_reconnecting', details: { written: false } })
    expect(typed).toEqual([])
})

test('T805 the Enter that meets the shell starting again is not pressed in another one, and the answer says the text was typed', async () => {
    const { host, a, first } = await shown('local')
    const sent = a.send({ text: SLOW_TEXT })
    await expect.poll(() => host.writes.length).toBe(1)
    await a.lose()
    host.ptys.delete(SESSION)
    const answered = await starting(a, host)
    expect(await sent).toMatchObject({ ...notTaken, details: { written: true } })
    answered()
    await expect.poll(shell(a)).toBeTruthy()
    expect(a.pty()!.gen).not.toBe(first)
    expect(host.writes).toEqual([{ gen: first, data: SLOW_TEXT }])
})

test('T805 control: a session closed here and shown again under its id takes input while its new shell is attached', async () => {
    const { host, a, first } = await shown('viewer')
    a.service.closeSession(SESSION)
    host.start(SESSION)
    const reopened = a.service.openSession({ workspaceId: 'w', name: 'again', client: 'other-macs', fixedId: SESSION, prompt: 'first message' })
    expect(await reopened).toMatchObject({ promptSent: true })
    expect(a.pty()!.gen).not.toBe(first)
    expect(host.typed()).toEqual([`${a.pty()!.gen}:first message`, `${a.pty()!.gen}:\r`])
})

/** Sessions whose generation is read before their first terminal exists. */
const starts: { name: string; open: (a: App) => Promise<{ id: string; sent: boolean }> }[] = [
    {
        name: 'a new session\'s prompt',
        open: async ({ service }) => {
            const opened = await service.openSession({ workspaceId: 'w', name: 'new', client: 'api', prompt: 'hello' })
            return { id: opened.session.id, sent: opened.promptSent }
        }
    },
    {
        name: 'a bot\'s first instruction',
        open: async ({ service }) => {
            const opened = await service.openSession({ workspaceId: 'w', name: 'bot', client: 'autocron', bot: 'scout', botPreamble: true, prompt: 'hello', promptGuard: { refuseDraft: true } })
            return { id: opened.session.id, sent: opened.promptSent }
        }
    },
    {
        name: 'a fork\'s first message',
        open: async ({ service, tm }) => {
            tm.foregroundProgram = async () => null
            const opened = await service.openFork({ parentId: SESSION, name: 'fork', command: 'claude', agent: 'claude', cliCommand: 'claude', prompt: 'hello' } as never)
            return { id: opened.sessionId, sent: opened.messageSent }
        }
    }
]

for (const { name, open } of starts) {
    test(`T805 control: ${name} goes into the first terminal of its session`, async () => {
        const { host, a } = await shown('local')
        const { id, sent } = await open(a)
        expect(sent).toBe(true)
        const { gen } = host.ptys.get(id)!
        expect(host.writes.map((write) => write.gen)).toEqual([gen, gen])
        expect(host.writes[0].data).toContain('hello')
        expect(host.writes[1].data).toBe('\r')
    })
}

test('T805 a new session\'s prompt is not typed into the shell that replaced its first one while the program started', async () => {
    const { host, a } = await shown('local')
    const opening = a.service.openSession({ workspaceId: 'w', name: 'new', client: 'api', prompt: 'hello' })
    await expect.poll(() => host.ptys.size).toBe(2)
    const id = a.sessions().at(-1)!.id
    await expect.poll(() => a.tm.hasTerminal(id)).toBe(true)
    host.restart()
    await a.reconnect()
    a.tm.writeInput(id, '\r', 'direct')
    expect(await opening).toMatchObject({ promptSent: false, promptRefused: { status: 409, code: 'disconnected', written: false } })
    expect(host.typed()).toEqual([])
})

for (const { name, kind, replace } of replacements) {
    test(`T805 a prompt for a loop that waits its turn is not typed into the new terminal: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await a.hold(text('first in line'))
        const typed = a.service.typeIntoLoop(SESSION, 'loop prompt')
        await replace(a, host)
        await anotherThan(first, a)
        await finish()
        expect(await typed).toBe('gone')
        expect(host.typed()).toEqual([])
    })

    test(`T805 the Enter of a loop prompt already typed is not pressed in the new terminal: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const write = a.tm.writeInput.bind(a.tm)
        let replaced: Promise<unknown> | undefined
        a.tm.writeInput = (id: string, data: string, source: string) => {
            const written = write(id, data, source)
            if (data === SLOW_TEXT) replaced = replace(a, host)
            return written
        }
        const typed = a.service.typeIntoLoop(SESSION, SLOW_TEXT)
        await expect.poll(() => replaced !== undefined).toBe(true)
        await replaced
        await anotherThan(first, a)
        expect(await typed).toBe('lost')
        expect(host.writes).toEqual([{ gen: first, data: SLOW_TEXT }])
    })
}

test('T805 the Enter pressed again for a loop prompt left in its box is not pressed in the new terminal', async () => {
    const { host, a, first } = await shown('viewer')
    a.tm.foregroundProgram = async () => 'claude'
    a.mirror.inputBox = () => ({ suggestion: '', typed: host.writes.length > 0 ? 'loop prompt' : '' })
    const typed = a.service.typeIntoLoop(SESSION, 'loop prompt', 'claude')
    await expect.poll(() => host.typed()).toEqual([`${first}:loop prompt`, `${first}:\r`])
    host.start(SESSION)
    await a.client.reattach(a.pty())
    await expect.poll(shell(a)).toBe(host.ptys.get(SESSION)?.gen)
    expect(await typed).toBe('lost')
    expect(host.typed()).toEqual([`${first}:loop prompt`, `${first}:\r`])
})

for (const { name, kind, back } of returns) {
    test(`T805 control: a prompt for a loop still goes into the same pty: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await a.hold(text('first in line,'))
        const typed = a.service.typeIntoLoop(SESSION, 'loop prompt')
        await back(a, host)
        await expect.poll(() => a.tm.showsLiveScreen(SESSION)).toBe(true)
        await finish()
        expect(await typed).toBe('submitted')
        expect(host.typed()).toEqual([`${first}:first in line,`, `${first}:loop prompt`, `${first}:\r`])
    })
}

test('T805 control: the AI mark handed back does not stop a prompt for a loop', async () => {
    const { host, a, first } = await shown('local')
    const finish = await a.hold(text('first in line'))
    const typed = a.service.typeIntoLoop(SESSION, 'loop prompt')
    a.service.clearAiControl(SESSION)
    expect(await finish()).toMatchObject(refusedUnwritten)
    expect(await typed).toBe('submitted')
    expect(host.typed()).toEqual([`${first}:loop prompt`, `${first}:\r`])
})

test('T805 a prompt for a loop that meets the shell starting again is not typed, also when the same one comes back', async () => {
    const { host, a, first } = await shown('local')
    const finish = await a.hold(text('first in line'))
    const typed = a.service.typeIntoLoop(SESSION, 'loop prompt')
    await a.lose()
    const answered = await starting(a, host)
    expect(await finish()).toMatchObject(notTaken)
    expect(await typed).toBe('gone')
    answered()
    await expect.poll(shell(a)).toBe(first)
    expect(host.typed()).toEqual([])
})

/** Autocron with one loop, whose terminal is the session's. */
function autocron(a: App, loopRefusal: () => Promise<string | null> = async () => null) {
    const data: Record<string, unknown> = {}
    const store = new CronStore({ get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) })
    let now = new Date(2026, 0, 1, 12).getTime()
    const crons = new CronService({
        store, loopRefusal, now: () => now,
        loops: () => ({
            projects: [{ id: 'loop', name: 'loop', path: os.tmpdir(), sourceWorkspaceId: 'w', createdAt: 0 }],
            sessions: [{ id: 'run', loopProjectId: 'loop', terminalId: SESSION, cliToolName: undefined, status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 0 }]
        }),
        typeIntoLoop: (id: string, prompt: string, pty: unknown) => a.service.typeIntoLoop(id, prompt, undefined, pty),
        hasTerminal: (id: string) => a.tm.hasTerminal(id),
        attachedPty: (id: string) => a.tm.attachedPty(id),
        ensureMainWindow: async () => {}, apiOn: () => true, notify() {}, focusSession: () => true, openSession: async () => { throw new Error('not here') }
    } as unknown as CronServiceDeps)
    const add = (prompt: string, schedule: string): string => {
        const made = crons.create({ name: prompt, schedule, mode: 'attach', loopProjectId: 'loop', prompt }, 'app')
        if (!made.ok) throw new Error(made.message)
        return made.cron.id
    }
    return {
        manual: (prompt: string) => crons.runNow(add(prompt, '0 0 1 1 *')),
        scheduled: async (prompt: string) => {
            const id = add(prompt, '* * * * *')
            now += 60_000
            await crons.tick()
            return store.runs(id)[0]
        }
    }
}

/** Two Autocron jobs of one loop: the first holds the loop's queue until `finish`, the second was asked for meanwhile. */
async function queued(a: App) {
    let finish = (): void => {}
    let entered = (): void => {}
    const held = new Promise<void>((resolve) => { finish = resolve })
    const reached = new Promise<void>((resolve) => { entered = resolve })
    let asked = 0
    const crons = autocron(a, async () => {
        if (++asked > 1) return null
        entered()
        await held
        return 'the first job ends here'
    })
    const first = crons.manual('first')
    await reached
    const second = crons.manual('second')
    return async () => {
        finish()
        await first
        return second
    }
}

for (const { name, kind, replace } of replacements) {
    test(`T805 a loop job that waits behind another one is not typed into the terminal that took its place meanwhile: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await queued(a)
        await replace(a, host)
        await anotherThan(first, a)
        expect(await finish()).toMatchObject({ status: 'failed', note: 'the loop terminal is gone' })
        expect(host.typed()).toEqual([])
    })
}

for (const { name, kind, back } of returns) {
    test(`T805 control: a loop job that waits behind another one goes into the same pty: ${name}`, async () => {
        const { host, a, first } = await shown(kind)
        const finish = await queued(a)
        await back(a, host)
        await expect.poll(() => a.tm.showsLiveScreen(SESSION)).toBe(true)
        expect(await finish()).toMatchObject({ status: 'started' })
        expect(host.typed()).toEqual([`${first}:second`, `${first}:\r`])
    })
}

/** The three ways a prompt is typed for someone who is not at the keyboard, and the answer when one write was refused. */
const ways: { way: string; type: (a: App, prompt: string) => Promise<unknown>; refused: (written: boolean) => Record<string, unknown>; done: unknown }[] = [
    { way: 'the API', type: (a, prompt) => a.send({ text: prompt }), refused: (written) => ({ status: 409, code: 'not_started', details: { written } }), done: 'sent' },
    ...(['manual', 'scheduled'] as const).map((trigger) => ({
        way: `a ${trigger} loop job`, type: (a: App, prompt: string) => autocron(a)[trigger](prompt),
        refused: (written: boolean) => ({ trigger, status: 'failed', note: written ? expect.stringContaining('may already have gone in') : 'the loop terminal is gone' }), done: expect.objectContaining({ trigger, status: 'started' })
    }))
]
const QUESTION = 'Do you want to proceed?\r\n\u276f 1. Yes, proceed\r\n  2. No\r\n\r\nEsc to cancel'
const RETRY_WOULD_COME_MS = 300

/** What happens to the same shell while the connection to it is away or just back. */
const meanwhile: { name: string; happens: (a: App, host: Host, back: () => Promise<void>) => Promise<string[]> }[] = [
    {
        name: 'a question came up',
        happens: async (a, host, back) => {
            host.screen = QUESTION
            await back()
            await expect.poll(() => a.mirror.showsAwaitingInput(SESSION)).toBe(true)
            return []
        }
    },
    {
        name: 'a person typed',
        happens: async (a, _host, back) => {
            await back()
            a.tm.writeInput(SESSION, 'HUMAN', 'direct')
            return ['HUMAN']
        }
    },
    {
        name: 'the connection is back and the screen here is still the old one',
        happens: async (a, host, back) => {
            host.screen = QUESTION
            host.slow = new Promise<void>(() => {})
            void back()
            await expect.poll(() => a.pty()!.writable).toBe(true)
            expect(a.mirror.showsAwaitingInput(SESSION)).toBe(false)
            return []
        }
    }
]

for (const { way, type, refused } of ways) for (const { name, happens } of meanwhile) for (const part of ['text', 'Enter'] as const) {
    test(`T805 ${part} of ${way} that was refused once is not typed later: ${name}`, async () => {
        const { host, a, first } = await shown('local')
        const write = a.tm.writeInput.bind(a.tm)
        let back: (() => Promise<void>) | undefined
        a.tm.writeInput = (id: string, data: string, source: string) => {
            if (!back && data === (part === 'text' ? 'old' : '\r')) back = a.drop()
            return write(id, data, source)
        }
        const answer = type(a, 'old')
        await expect.poll(() => back !== undefined).toBe(true)
        const others = await happens(a, host, back!)
        await new Promise((resolve) => setTimeout(resolve, RETRY_WOULD_COME_MS))
        const typed = part === 'Enter' ? ['old'] : []
        expect.soft(host.typed()).toEqual([...typed, ...others].map((data) => `${first}:${data}`))
        expect.soft(await answer).toMatchObject(refused(part === 'Enter'))
        expect(a.pty()!.gen).toBe(first)
    })
}

test('T805 control: with no gap the same bytes go in, each once', async () => {
    const { host, a, first } = await shown('local')
    for (const { type, done } of ways) expect(await type(a, 'two\nlines')).toEqual(done)
    for (const input of [{ text: 'left', submit: false }, { keys: ['up', 'escape', 'enter'] }, { text: '', submit: true }, { text: 'then', keys: ['tab'] }]) {
        expect(await a.send(input)).toBe('sent')
    }
    expect(host.typed()).toEqual([
        'two\rlines', '\r', 'two lines', '\r', 'two lines', '\r',
        'left', '\x1b[A', '\x1b', '\r', '\r', 'then', '\r', '\t'
    ].map((data) => `${first}:${data}`))
})

const RULE = '\u2500'.repeat(20)
const IDLE_SCREEN = [RULE, '\u276f ', RULE]
const WORKING_SCREEN = ['\u273b Working\u2026 (esc to interrupt)', ...IDLE_SCREEN]
const WORDS = 'the words'

/** The Chat over a Claude session, whose input box holds what was typed into its shell since the last Enter. */
async function chatting(kind: Kind, session: Partial<TerminalSession> = {}, folder?: string, agent = 'claude') {
    const host = new Host()
    if (kind === 'viewer') host.start(SESSION)
    const a = app(kind, host, [{ id: SESSION, name: 'work', cliToolName: 'claude', ...session }], folder)
    await a.show()
    const state = { working: false, refusal: null as string | null, screen: null as (() => string[]) | null, inputShown: true, atFront: async () => {} }
    const into = (gen?: string | null) => {
        const sent: string[] = []
        let box = ''
        for (const write of host.writes) {
            if (write.gen !== gen) continue
            if (write.data !== '\r') box += write.data
            else if (box) {
                sent.push(box)
                box = ''
            }
        }
        return { box, sent }
    }
    a.tm.foregroundProgram = async () => 'claude'
    a.mirror.inputBox = a.mirror.opencodeInput = () => (state.inputShown ? { typed: into(a.pty()?.gen).box, suggestion: '' } : null) as never
    a.mirror.screen = () => state.screen?.() ?? (state.working ? WORKING_SCREEN : IDLE_SCREEN)
    a.mirror.lastOutputAt = () => 0
    let looks = 0
    a.mirror.outputCount = () => ++looks
    a.service['deps'].remoteInputRefusal = () => state.refusal
    const chat = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'c', cliToolName: agent }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: a.mirror, hasTerminal: (id: string) => a.tm.hasTerminal(id), inputRefusal: () => state.refusal, attachedPty: (id: string) => a.tm.attachedPty(id),
        writeInput: (id: string, data: string) => { a.tm.writeInput(id, data) },
        type: (...message: Parameters<ControlApiService['typeForChat']>) => a.service.typeForChat(...message),
        agentProcess: async () => {
            await state.atFront()
            return '4242'
        },
        onChange: () => undefined
    } as unknown as ConversationServiceDeps)
    const queue = async (): Promise<string> => {
        state.working = true
        expect(await chat.send(SESSION, WORDS)).toEqual({ status: 'queued' })
        return (await chat.getConversation(SESSION)).queued[0].id
    }
    const poll = () => (chat as unknown as { pollRound(): Promise<void> }).pollRound()
    const unsent = async () => (await chat.getConversation(SESSION)).unsent ?? []
    return { host, a, first: host.ptys.get(SESSION)!.gen, state, chat, queue, poll, unsent, box: () => into(a.pty()?.gen).box, sent: () => into(a.pty()?.gen).sent }
}
type Chatting = Awaited<ReturnType<typeof chatting>>

const notSubmitted = { status: 'rejected', reason: 'not_submitted' }
const replacedRefusal = { status: 'rejected', reason: 'not_running', message: expect.stringContaining('its terminal was replaced by a new one') }
/** The Chat's ways to type a message: `go` types it, `later` is what the app does on its own afterwards, `again` what the person does. */
const messages: {
    way: string
    go: (c: Chatting) => Promise<unknown>
    later?: (c: Chatting, answer: unknown) => Promise<unknown>
    again?: (c: Chatting) => Promise<unknown>
    done: unknown
    left: (c: Chatting, answer: unknown, replaced: boolean, remoteBot?: boolean) => Promise<void>
}[] = [
    {
        way: 'Send now', done: { status: 'sent' },
        go: async (c) => c.chat.sendQueuedNow(SESSION, await c.queue()),
        left: async (c, answer, replaced) => {
            expect.soft(answer).toMatchObject(replaced ? replacedRefusal : notSubmitted)
            expect.soft((await c.chat.getConversation(SESSION)).queued).toEqual([])
            expect.soft(await c.unsent()).toMatchObject([{ text: WORDS, reason: replaced ? 'failed' : 'not_submitted' }])
        }
    },
    {
        way: 'the queue', done: undefined,
        go: async (c) => {
            await c.queue()
            c.state.working = false
            await c.poll()
        },
        again: async (c) => c.chat.sendQueuedNow(SESSION, (await c.unsent())[0].id),
        left: async (c, _answer, replaced) => {
            expect.soft((await c.chat.getConversation(SESSION)).queued).toEqual([])
            expect.soft(await c.unsent()).toMatchObject([{ text: WORDS, reason: replaced ? 'failed' : 'not_submitted' }])
        }
    },
    {
        way: 'a session notice', done: { status: 'sent' },
        go: (c) => c.chat.deliverNotice(SESSION, WORDS, 0),
        later: async (c, answer) => (answer as { status: string }).status === 'waiting' ? c.chat.deliverNotice(SESSION, WORDS, 0) : undefined,
        left: async (_c, answer, _replaced, remoteBot) => { expect.soft(answer).toEqual({ status: remoteBot ? 'left' : 'unknown' }) }
    },
    {
        way: 'a message at rest', done: { status: 'sent' },
        go: (c) => c.chat.send(SESSION, WORDS),
        again: (c) => c.chat.send(SESSION, WORDS),
        left: async (_c, answer, replaced) => { expect.soft(answer).toMatchObject(replaced ? replacedRefusal : notSubmitted) }
    }
]

/** Runs `then` at the first write of `data` from the Chat — before it is taken, or after. */
function atWrite(c: Chatting, data: string, when: 'before' | 'after', then: () => void): void {
    const write = c.a.tm.writeInput.bind(c.a.tm)
    let done = false
    c.a.tm.writeInput = (id: string, written: string, source: string) => {
        const now = !done && written.endsWith(data) && source === 'control'
        if (now) done = true
        if (now && when === 'before') then()
        const taken = write(id, written, source)
        if (now && when === 'after') then()
        return taken
    }
}

const interruptions: { name: string; kind: Kind; replaced?: true; arm: (c: Chatting) => () => Promise<unknown> }[] = [
    {
        name: 'its Enter was refused', kind: 'local',
        arm: (c) => {
            let back = async (): Promise<void> => {}
            atWrite(c, '\r', 'before', () => { back = c.a.drop() })
            return () => back()
        }
    },
    {
        name: 'its host dropped after the text', kind: 'remote',
        arm: (c) => {
            let back = async (): Promise<void> => {}
            atWrite(c, WORDS, 'after', () => {
                back = c.a.drop()
                c.state.refusal = 'The connection to the host dropped'
            })
            return async () => {
                await back()
                c.state.refusal = null
            }
        }
    },
    {
        name: 'its shell was replaced after the text', kind: 'viewer', replaced: true,
        arm: (c) => {
            atWrite(c, WORDS, 'after', () => {
                c.host.start(SESSION)
                void c.a.client.reattach(c.a.pty())
            })
            return () => anotherThan(c.first, c.a)
        }
    }
]

for (const { way, go, later, left } of messages) for (const { name, kind, replaced = false, arm } of interruptions) {
    test(`T805 ${way} does not type a message twice: ${name}`, async () => {
        const c = await chatting(kind)
        const back = arm(c)
        const answer = await go(c)
        await left(c, answer, replaced)
        await back()
        expect(c.box()).toBe(replaced ? '' : WORDS)
        if (!replaced) c.a.enter()
        c.state.working = false
        await later?.(c, answer)
        await c.poll()
        await c.poll()
        expect(c.host.writes.filter((write) => write.data === WORDS)).toEqual([{ gen: c.first, data: WORDS }])
    })
}

for (const { way, go, later, again, done } of messages) {
    test(`T805 control: ${way} types a message whose text was refused once more, and once`, async () => {
        const c = await chatting('local')
        let back = async (): Promise<void> => {}
        atWrite(c, WORDS, 'before', () => { back = c.a.drop() })
        const answer = await go(c)
        expect(answer).not.toEqual({ status: 'sent' })
        expect(c.host.writes).toEqual([])
        await back()
        c.state.working = false
        await later?.(c, answer)
        await again?.(c)
        await c.poll()
        expect(c.sent()).toEqual([WORDS])
        expect(await c.unsent()).toEqual([])
    })

    test(`T805 control: ${way} types a message once when nothing interrupts it`, async () => {
        const c = await chatting('local')
        expect(await go(c)).toEqual(done)
        c.state.working = false
        await c.poll()
        expect(c.host.typed()).toEqual([`${c.first}:${WORDS}`, `${c.first}:\r`])
        expect(await c.unsent()).toEqual([])
    })
}

/** Another shell takes the session's place under its id, in the terminal shown here. */
async function replaceShell(c: Chatting): Promise<string> {
    c.host.start(SESSION)
    void c.a.client.reattach(c.a.pty())
    await anotherThan(c.first, c.a)
    return c.host.ptys.get(SESSION)!.gen
}

for (const { way, go, later } of messages) {
    test(`T805 ${way} whose shell is replaced before anything is typed waits for its agent in the new one`, async () => {
        const c = await chatting('viewer')
        let second = ''
        // a waiting message looks at the program in front once more when it is queued
        let looks = way === 'Send now' || way === 'the queue' ? 2 : 1
        c.state.atFront = async () => { if (--looks === 0) second = await replaceShell(c) }
        const answer = await go(c)
        expect(second).not.toBe('')
        expect.soft(c.host.typed()).toEqual([])
        c.state.working = false
        c.state.inputShown = false
        c.state.screen = () => ['mini:~ june$ ']
        await c.poll()
        await later?.(c, answer)
        expect.soft(c.host.typed()).toEqual([])
        c.state.inputShown = true
        c.state.screen = null
        await c.poll()
        await later?.(c, answer)
        await c.poll()
        expect(c.host.typed()).toEqual([`${second}:${WORDS}`, `${second}:\r`])
        expect(await c.unsent()).toEqual([])
    })
}

const waitsInNewTerminal = { status: 'queued', notice: expect.stringContaining('replaced by a new one') }
/** FIRST is on its way when SECOND is sent and the shell is replaced: `look`, while the screen is read again; `lane`, while it waits its turn. */
async function overtaken(c: Chatting, during: 'look' | 'lane') {
    let second: unknown
    const interrupt = async () => {
        second = await c.chat.send(SESSION, 'SECOND')
        await replaceShell(c)
    }
    let first: Promise<unknown>
    if (during === 'look') {
        const flush = c.a.mirror.flush.bind(c.a.mirror)
        let looks = 0
        c.a.mirror.flush = async (id: string) => {
            if (++looks === 2) await interrupt()
            return flush(id)
        }
        first = c.chat.send(SESSION, 'FIRST')
    } else {
        let done = (): void => {}
        const earlier = c.chat['inLane'](SESSION, () => new Promise<void>((resolve) => { done = resolve }))
        first = c.chat.send(SESSION, 'FIRST')
        await expect.poll(() => c.chat['entry'](SESSION).sending).toBe(true)
        await interrupt()
        done()
        await earlier
    }
    expect.soft(await first).toMatchObject(waitsInNewTerminal)
    expect(second).toEqual({ status: 'queued' })
    expect(c.host.typed()).toEqual([])
}
const words = (rows: { text: string }[] | undefined) => rows?.map((row) => row.text)

for (const during of ['look', 'lane'] as const) {
    test(`T805 a message kept from a replaced shell goes before the one sent after it (${during})`, async () => {
        const c = await chatting('viewer')
        await overtaken(c, during)
        const shown = await c.chat.getConversation(SESSION)
        expect.soft(words(shown.queued)).toEqual(['FIRST', 'SECOND'])
        expect.soft(shown.queueHeld).toMatchObject({ reason: 'no_input_line' })
        for (let i = 0; i < 3; i++) await c.poll()
        expect(c.sent()).toEqual(['FIRST', 'SECOND'])
    })

    test(`T805 messages kept from two replaced shells go in the order they were sent (${during})`, async () => {
        const c = await chatting('viewer')
        await overtaken(c, during)
        let again = async (): Promise<void> => {
            again = async () => {}
            const was = c.a.pty()!.gen!
            c.host.start(SESSION)
            void c.a.client.reattach(c.a.pty())
            // a second loss this soon is connected again with Enter
            await expect.poll(() => c.a.tm.awaitsNewShell(SESSION)).toBe(true)
            c.a.enter()
            await anotherThan(was, c.a)
        }
        c.state.atFront = () => again()
        await c.poll()
        expect.soft(words((await c.chat.getConversation(SESSION)).queued)).toEqual(['FIRST', 'SECOND'])
        expect(c.host.typed()).toEqual([])
        for (let i = 0; i < 3; i++) await c.poll()
        expect(c.sent()).toEqual(['FIRST', 'SECOND'])
    })

    test(`T805 messages whose agent did not come back are listed as not sent in the order they were sent, also after a Retry (${during})`, async () => {
        const c = await chatting('viewer')
        await overtaken(c, during)
        c.chat['deps'].agentProcess = async () => null
        await c.poll()
        expect.soft(words(await c.unsent())).toEqual(['FIRST', 'SECOND'])
        const first = (await c.unsent()).find((row) => row.text === 'FIRST')!
        expect(await c.chat.sendQueuedNow(SESSION, first.id)).toMatchObject({ status: 'rejected', reason: 'no_agent' })
        expect(words(await c.unsent())).toEqual(['FIRST', 'SECOND'])
        expect(c.host.typed()).toEqual([])
    })
}

test('T805 a message whose shell is replaced as it goes out, by one whose agent is still starting, goes there first and once', async () => {
    const c = await chatting('viewer')
    const ready = c.a.service['waitForPty'].bind(c.a.service)
    c.a.service['waitForPty'] = async (id, ms) => {
        if (c.a.pty()?.gen === c.first) {
            expect(await c.chat.send(SESSION, 'SECOND')).toEqual({ status: 'queued' })
            await replaceShell(c)
            c.state.refusal = REMOTE_AGENT_STARTING
        }
        return ready(id, ms)
    }
    expect.soft(await c.chat.send(SESSION, 'FIRST')).toMatchObject(waitsInNewTerminal)
    for (let i = 0; i < 3; i++) await c.poll()
    expect.soft(words((await c.chat.getConversation(SESSION)).queued)).toEqual(['FIRST', 'SECOND'])
    expect(c.host.typed()).toEqual([])
    c.state.refusal = null
    for (let i = 0; i < 3; i++) await c.poll()
    expect(c.sent()).toEqual(['FIRST', 'SECOND'])
    expect(await c.unsent()).toEqual([])
})

/** A phone that can be switched off: what it left waiting goes then, and its access is asked again at each step. */
function phoneOf(c: Chatting) {
    const phone = { on: true, from: { origin: 'device:one', allowed: () => phone.on }, off: () => { phone.on = false; phoneQueueHooks(c.chat).phoneOff() } }
    return phone
}
const phoneWays: { sent: string; go: (c: Chatting, from: ReturnType<typeof phoneOf>['from']) => Promise<unknown> }[] = [
    { sent: 'at rest', go: (c, from) => c.chat.send(SESSION, 'FIRST', from) },
    ...(['by itself', 'with Send now', 'with Send now on this Mac'] as const).map((sent) => ({
        sent,
        go: async (c: Chatting, from: ReturnType<typeof phoneOf>['from']) => {
            c.state.working = true
            expect(await c.chat.send(SESSION, 'FIRST', from)).toEqual({ status: 'queued' })
            c.state.working = false
            if (sent === 'by itself') return c.poll()
            return c.chat.sendQueuedNow(SESSION, (await c.chat.getConversation(SESSION)).queued[0].id, sent === 'with Send now' ? from : undefined)
        }
    }))
]
for (const { sent, go } of phoneWays) for (const off of [true, false]) {
    test(`T805 a phone's message (${sent}) on its way as another shell comes whose agent is still starting: ${off ? 'gone with the phone switched off, also once it is on again' : 'typed once, before the one sent after it'}`, async () => {
        const c = await chatting('viewer')
        const phone = phoneOf(c)
        const ready = c.a.service['waitForPty'].bind(c.a.service)
        c.a.service['waitForPty'] = async (id, ms) => {
            if (c.a.pty()?.gen === c.first) {
                expect(await c.chat.send(SESSION, 'SECOND', phone.from)).toEqual({ status: 'queued' })
                await replaceShell(c)
                c.state.refusal = REMOTE_AGENT_STARTING
                c.state.inputShown = false
                if (off) phone.off()
            }
            return ready(id, ms)
        }
        await go(c, phone.from)
        expect.soft(words((await c.chat.getConversation(SESSION)).queued)).toEqual(off ? [] : ['FIRST', 'SECOND'])
        for (let i = 0; i < 3; i++) await c.poll()
        phone.on = true
        c.state.refusal = null
        c.state.inputShown = true
        for (let i = 0; i < 3; i++) await c.poll()
        expect.soft(await c.unsent()).toEqual([])
        expect(c.sent()).toEqual(off ? [] : ['FIRST', 'SECOND'])
        if (off) expect(c.host.typed()).toEqual([])
    })
}

for (const whose of ['this Mac', 'the phone'] as const) {
    test(`T805 a waiting message of ${whose} that a phone sends now, switched off before its Enter, is not typed again`, async () => {
        const c = await chatting('viewer')
        const phone = phoneOf(c)
        c.state.working = true
        expect(await c.chat.send(SESSION, WORDS, whose === 'the phone' ? phone.from : undefined)).toEqual({ status: 'queued' })
        c.state.working = false
        atWrite(c, WORDS, 'after', phone.off)
        const { id } = (await c.chat.getConversation(SESSION)).queued[0]
        expect.soft(await c.chat.sendQueuedNow(SESSION, id, phone.from)).toEqual({ status: 'rejected', reason: 'revoked', message: 'This device was disconnected from the Mac.' })
        expect.soft((await c.chat.getConversation(SESSION)).queued).toEqual([])
        expect.soft(await c.unsent()).toMatchObject(whose === 'the phone' ? [] : [{ id, reason: 'failed', message: expect.stringContaining('already typed') }])
        phone.on = true
        await replaceShell(c)
        for (let i = 0; i < 3; i++) await c.poll()
        expect(c.host.typed()).toEqual([`${c.first}:${WORDS}`])
    })
}

for (const sent of ['by itself', 'with Send now'] as const) {
    test(`T805 a waiting message held for the input line of a new shell, then refused ${sent} while its agent starts, stays queued once`, async () => {
        const c = await chatting('viewer')
        const id = await c.queue()
        c.state.working = false
        const second = await replaceShell(c)
        c.state.refusal = REMOTE_AGENT_STARTING
        const send = () => sent === 'by itself' ? c.poll() : c.chat.sendQueuedNow(SESSION, id)
        for (const inputShown of [false, true, false]) {
            c.state.inputShown = inputShown
            c.state.screen = inputShown ? null : () => ['mini:~ june$ ']
            await send()
            expect((await c.chat.getConversation(SESSION)).queued).toMatchObject([{ id }])
            expect(await c.unsent()).toEqual([])
        }
        expect(c.host.typed()).toEqual([])
        c.state.inputShown = true
        c.state.screen = c.state.refusal = null
        await send()
        await c.poll()
        expect(c.host.typed()).toEqual([`${second}:${WORDS}`, `${second}:\r`])
    })
}

test('T805 Stop in a shell that was replaced says so, also while the agent of the new one starts', async () => {
    const c = await chatting('viewer')
    c.state.working = true
    const flush = c.a.mirror.flush.bind(c.a.mirror)
    c.a.mirror.flush = async (id: string) => {
        if (c.a.pty()?.gen === c.first) await replaceShell(c)
        c.state.refusal = REMOTE_AGENT_STARTING
        return flush(id)
    }
    expect(await c.chat.interrupt(SESSION)).toMatchObject({ status: 'rejected', message: expect.stringContaining('replaced by a new one') })
    expect(c.host.typed()).toEqual([])
})

for (const agent of ['claude', 'opencode']) for (const sent of ['by itself', 'with Send now'] as const) {
    if (agent === 'claude' && sent === 'by itself') continue
    test(`T805 a waiting message is not typed ${sent} into a new shell before ${agent} shows its input there`, async () => {
        const c = await chatting('viewer', {}, undefined, agent)
        c.state.screen = () => ['  \u2b1d\u25a0\u25a0\u25a0\u25a0\u25a0\u25a0\u2b1d  esc interrupt', '']
        const id = await c.queue()
        c.state.working = false
        const second = await replaceShell(c)
        c.state.inputShown = false
        c.state.screen = () => ['mini:~ june$ ']
        const send = () => sent === 'by itself' ? c.poll() : c.chat.sendQueuedNow(SESSION, id)
        await send()
        expect(c.host.typed()).toEqual([])
        expect((await c.chat.getConversation(SESSION)).queued).toMatchObject([{ id }])
        c.state.inputShown = true
        c.state.screen = () => IDLE_SCREEN
        await send()
        expect(c.host.typed()).toEqual([`${second}:${WORDS}`, `${second}:\r`])
    })
}

const PERMISSION = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.312-permission.txt'), 'utf8').trimEnd().split('\n')
/** The dialog with the option highlighted that the arrows typed so far moved to. */
const permission = (c: Chatting) => (): string[] => {
    const at = 1 + c.host.writes.filter((write) => write.data === '\x1b[B').length
    return PERMISSION.map((row) => /^ [\u276f ] \d\. /.test(row) ? ` ${row[3] === String(at) ? '\u276f' : ' '}${row.slice(2)}` : row)
}
const opencodeWorking = (c: Chatting) => (): string[] =>
    [`  \u2b1d\u25a0\u25a0\u25a0\u25a0\u25a0\u25a0\u2b1d  esc ${c.host.writes.length > 0 ? 'again to ' : ''}interrupt`, '']
const pickSecond = (c: Chatting) => {
    c.state.screen = permission(c)
    return c.chat.answerPrompt(SESSION, { signature: readPrompt(c.state.screen(), 'claude')!.signature, optionIndex: 1 })
}
const leaveDraft = (c: Chatting) => { c.host.writes.push({ gen: c.first, data: 'DRAFT' }) }
/** What a person does to the screen they see. `after`: how many keys are in when the shell is replaced; the screen here still looks the same. */
const onScreen: { does: string; agent?: string; after: number; keys: string[]; before?: (c: Chatting) => void; go: (c: Chatting) => Promise<unknown>; answer: Record<string, unknown> }[] = [
    { does: 'picking an option', after: 0, keys: [], go: pickSecond, answer: { status: 'rejected', reason: 'not_running' } },
    { does: 'the Enter of a picked option', after: 1, keys: ['\x1b[B'], go: pickSecond, answer: { status: 'rejected', reason: 'not_running' } },
    { does: 'Stop', after: 0, keys: [], before: (c) => { c.state.working = true }, go: (c) => c.chat.interrupt(SESSION), answer: { status: 'rejected', reason: 'not_running' } },
    { does: 'the second Esc of Stop', agent: 'opencode', after: 1, keys: ['\x1b'], before: (c) => { c.state.screen = opencodeWorking(c) }, go: (c) => c.chat.interrupt(SESSION), answer: { status: 'rejected', reason: 'not_running' } },
    { does: 'moving a draft to the terminal', after: 0, keys: [], go: (c) => c.chat.placeDraftInTerminal(SESSION, WORDS), answer: { status: 'refused', reason: 'not_running' } },
    { does: 'moving a draft to the Chat', after: 0, keys: [], before: leaveDraft, go: (c) => c.chat.takeTerminalDraft(SESSION), answer: { status: 'left' } }
]
for (const { does, agent, after, keys, before, go, answer } of onScreen) {
    test(`T805 ${does} is not done in the shell that took the place of the one on screen`, async () => {
        const c = await chatting('viewer', {}, undefined, agent)
        before?.(c)
        const drafts = c.host.writes.length
        c.a.mirror.inputBox = () => ({ typed: c.host.writes.map((write) => write.data).filter((data) => !data.startsWith('\x1b')).join(''), typedRows: 1, suggestion: '' }) as never
        let replaced: Promise<string> | null = null
        const flush = c.a.mirror.flush.bind(c.a.mirror)
        c.a.mirror.flush = async (id: string) => {
            if (c.host.writes.length - drafts === after) await (replaced ??= replaceShell(c))
            return flush(id)
        }
        expect.soft(await go(c)).toMatchObject(answer)
        expect(replaced).not.toBeNull()
        expect(c.host.typed().slice(drafts)).toEqual(keys.map((key) => `${c.first}:${key}`))
    })
}

/** index.ts's own `type` for the Chat, over the services given: index.ts itself starts the app when it is loaded. */
function chatTypeOfIndex(services: { sessionById: unknown; remoteBots: unknown; controlApiService: unknown }): ConversationServiceDeps['type'] {
    const source = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    const start = source.indexOf('async (id, text, allowed, agent, options) => {')
    expect(start).toBeGreaterThan(0)
    const code = ts.transpile(`(${source.slice(start, source.indexOf('\n    },', start) + 6)})`, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
    const scope = { ...services, ControlApiError, RemoteApiError }
    return new Function(...Object.keys(scope), `return ${code}`)(...Object.values(scope))
}

const servers: ControlApiServer[] = []
test.afterEach(async () => {
    for (const server of servers.splice(0)) await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
})

/**
 * The Chat of a bot's session that runs on another Mac and has not had its first message: it goes through that Mac's
 * API to its BotService. `answered`: what that Mac's refusals look like when they come back.
 */
async function chattingAcross(kind: Kind, answered: (error: Record<string, unknown>) => void = () => {}) {
    const root = test.info().outputPath('bots')
    const home = path.join(root, 'event')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'SOUL.md'), 'event')
    const c = await chatting(kind, { bot: 'event', botPreamble: true, role: 'lead', cwd: home, initialCommand: 'claude' }, home)
    const { service } = c.a
    const bots = new BotService({
        root: () => root, sessions: () => botSessionsIn(c.a.workspaces()), itemCounts: () => ({ open: 0, needsYou: 0 }), exited: () => false,
        send: async (id: string, words: string, client: string, caller: string | undefined, guard: object) =>
            (await service.sendInput(id, { text: words, submit: true, client, caller, refuseDraft: true, botPreamble: true, ...guard })).submitted !== false
    } as unknown as ConstructorParameters<typeof BotService>[0])
    service['deps'].bots = () => bots
    const kept = new Map<string, unknown>()
    const server = new ControlApiServer({ service, store: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, value) }, appVersion: 'test', homeDir: root })
    servers.push(server)
    const before = process.env.CLIMANAGER_HOME
    process.env.CLIMANAGER_HOME = root
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    if (before === undefined) delete process.env.CLIMANAGER_HOME
    else process.env.CLIMANAGER_HOME = before
    expect(state.running, state.error).toBe(true)
    const remoteBots = new RemoteBots({
        hosts: () => [{ target: 'mini', hostId: 'h', name: 'Mini' }], show: async () => true, apiOn: () => true,
        call: async (_host, { method, path: route, body }) => {
            const response = await fetch(state.url + route, {
                method, headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
            })
            const answer = await response.json() as { error?: Record<string, unknown> }
            if (answer.error) answered(answer.error)
            return { status: response.status, body: Buffer.from(JSON.stringify(answer)) }
        }
    })
    expect((await remoteBots.list())[0]).toMatchObject({ problem: null })
    expect(remoteBots.owedPreamble('mini', SESSION)).not.toBeNull()
    c.chat['deps'].type = chatTypeOfIndex({ sessionById: () => ({ remote: { hostOwned: true, host: 'mini' } }), remoteBots, controlApiService: service })
    return c
}

for (const { way, go, later, left } of messages) for (const { name, kind, replaced = false, arm } of interruptions.filter(({ kind }) => kind !== 'remote')) {
    test(`T805 ${way} does not type a message to a bot on another Mac twice: ${name}`, async () => {
        const c = await chattingAcross(kind)
        const back = arm(c)
        const answer = await go(c)
        await left(c, answer, replaced, true)
        await back()
        if (!replaced) c.a.enter()
        c.state.working = false
        await later?.(c, answer)
        await c.poll()
        await c.poll()
        expect(c.host.writes.filter((write) => write.data.endsWith(WORDS)).map((write) => write.gen)).toEqual([c.first])
    })
}

test('T805 control: a refusal from another Mac that does not say whether it typed leaves a message sent now in the queue', async () => {
    const c = await chattingAcross('local', (error) => { delete error.written })
    const enterRefused = interruptions[0].arm(c)
    expect(await messages[0].go(c)).toMatchObject({ status: 'rejected', reason: 'not_running' })
    expect((await c.chat.getConversation(SESSION)).queued).toMatchObject([{ text: WORDS }])
    expect(await c.unsent()).toEqual([])
    await enterRefused()
    c.chat.cancelQueued(SESSION)
})

for (const { way, go, done } of messages) {
    test(`T805 control: ${way} types a message to a bot on another Mac once when nothing interrupts it`, async () => {
        const c = await chattingAcross('local')
        expect(await go(c)).toEqual(done)
        c.state.working = false
        await c.poll()
        expect(c.sent()).toEqual([expect.stringMatching(new RegExp(`.+${WORDS}$`))])
        expect(await c.unsent()).toEqual([])
    })
}

test('T805 a host that drops says whether part of the input was typed', async () => {
    for (const [data, written] of [['one', false], ['\r', true]] as const) {
        const c = await chatting('remote')
        atWrite(c, 'one', 'after', () => { if (written) c.state.refusal = 'dropped' })
        if (!written) {
            const flush = c.a.mirror.flush.bind(c.a.mirror)
            c.a.mirror.flush = async (id: string) => {
                const caughtUp = await flush(id)
                c.state.refusal = 'dropped'
                return caughtUp
            }
        }
        expect(await c.a.send({ text: 'one' }), data).toMatchObject({ status: 409, code: 'remote_disconnected', details: { written } })
        expect(c.host.writes).toHaveLength(written ? 1 : 0)
    }
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 100))

test('T805 a close ends the shell it was about, not the one that started while the host was asked what is left', async () => {
    const { host, a } = await shown('remote')
    const list = a.client.list.bind(a.client)
    let answered = (): void => {}
    const asked = new Promise<void>((resolve) => { answered = resolve })
    a.client.list = async () => {
        await asked
        return list()
    }
    a.service.closeSession(SESSION)
    expect(host.ptys.has(SESSION)).toBe(false)
    const next = host.start(SESSION)
    answered()
    await settled()
    expect(host.ptys.get(SESSION)?.gen).toBe(next)
})

test('T805 a close does not end the shell that took the place of the one shown, before the host said so', async () => {
    const { host, a } = await shown('remote')
    const next = host.start(SESSION)
    a.service.closeSession(SESSION)
    await settled()
    expect(host.ptys.get(SESSION)?.gen).toBe(next)
})

test('T805 control: a close that did not reach the host ends the shell once the host is asked', async () => {
    const { host, a } = await shown('remote')
    a.client.closeConnection()
    a.service.closeSession(SESSION)
    expect(host.ptys.has(SESSION)).toBe(true)
    await expect.poll(() => host.ptys.has(SESSION)).toBe(false)
})

test('T805 control: a close of a session no view of this run took over ends its shell on the host', async () => {
    const host = new Host()
    host.start(SESSION)
    const a = app('remote', host)
    a.service.closeSession(SESSION)
    await expect.poll(() => host.ptys.has(SESSION)).toBe(false)
})

for (const kind of ['remote', 'local'] as const) for (const same of [false, true]) {
    test(`T805 ${same ? 'control: a close while the same shell is attached to again ends it' : 'a close while another shell is attached to does not end that one'} (${kind})`, async () => {
        const { host, a, first } = await shown(kind)
        await a.lose()
        const there = same ? first : host.start(SESSION)
        let answered = (): void => {}
        host.slow = new Promise<void>((resolve) => { answered = resolve })
        a.enter()
        await expect.poll(() => a.tm.spawning.has(SESSION)).toBe(true)
        a.service.closeSession(SESSION)
        answered()
        await expect.poll(() => a.tm.spawning.has(SESSION)).toBe(false)
        await settled()
        expect(a.tm.hasTerminal(SESSION)).toBe(false)
        expect(host.ptys.get(SESSION)?.gen).toBe(same ? undefined : there)
    })
}

/** A session on another Mac's daemon next to one in the daemon here, and how each of them ended. */
async function besideOneHere() {
    const { host, a } = await shown('remote')
    const here = new Host().client() as any
    a.tm.setPtyDaemon(here, { spawnNew: true })
    const route = a.tm.remoteRoute
    a.tm.remoteRoute = (id: string) => id === SESSION ? route(id) : null
    await a.tm.attachView('here', os.tmpdir(), 80, 24)
    const ends: Record<string, unknown> = {}
    a.tm.events.on('exited', (id: string, exit: unknown) => { ends[id] = exit })
    return { host, a, here, ends, ptyHere: a.tm.terminals.get('here') as any }
}

test('T805 turning the daemon here off does not mark a shell on another Mac as ended with it', async () => {
    const { a, ends, ptyHere } = await besideOneHere()
    await a.tm.endDaemonTerminals()
    ptyHere.emitExit({ exitCode: 0 })
    a.pty()!['emitExit']({ exitCode: 7 })
    expect(ends.here).toEqual({ by: 'host', exitCode: 0 })
    expect(ends[SESSION]).toMatchObject({ by: 'program', exitCode: 7 })
    expect(a.tm.awaitsNewShell('here')).toBe(true)
    expect(a.tm.awaitsNewShell(SESSION)).toBe(false)
})

test('T805 turning the daemon here off while it is out of reach marks no shell: one that ends later ended by itself', async () => {
    const { a, here, ends, ptyHere } = await besideOneHere()
    here.closeConnection()
    await a.tm.endDaemonTerminals()
    ptyHere.emitExit({ exitCode: 7 })
    expect(ends.here).toMatchObject({ by: 'program', exitCode: 7 })
})
