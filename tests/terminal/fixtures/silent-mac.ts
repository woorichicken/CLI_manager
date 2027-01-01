import { mkdtempSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { Duplex } from 'stream'
import ts from 'typescript'
import { expect } from '@playwright/test'
import { ControlApiService, type ControlApiDeps } from '../../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../../src/main/ConversationService'
import { HostCatalog } from '../../../src/main/HostCatalog'
import { RemoteSessions } from '../../../src/main/RemoteSessions'
import { TerminalMirror } from '../../../src/main/TerminalMirror'
import { TranscriptReader } from '../../../src/main/TranscriptReader'
import { PtyDaemonClient, ptyDaemonPaths } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import type { Workspace } from '../../../src/shared/types'
import { TerminalManager } from './terminal-manager'

/**
 * A session that runs on another Mac, and the link to it going silent. The app's side is the real services with
 * index.ts' own lines between them; made up are that Mac's terminal daemon with one Claude-like agent, and the ssh pipe.
 * For specs with `skipWaits()`.
 */
export const SESSION = 's'
export const HOST = 'mini'
const RULE = '─'.repeat(80)
export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const entry = readFileSync(path.join(__dirname, '../../../src/main/index.ts'), 'utf8')
function lines(from: string, to: string): string {
    const start = entry.indexOf(from)
    const end = entry.indexOf(to, start + from.length)
    if (start < 0 || end < 0) throw new Error(`index.ts has no «${from}» … «${to}»`)
    return entry.slice(start, end)
}
const wiring = ts.transpile([
    lines('const remoteRefusal =', 'const workspaceNameOf ='),
    lines('terminalManager.setRemoteDaemons({', 'terminalManager.onRemoteConnection ='),
    'return remoteRefusal'
].join('\n'), { target: ts.ScriptTarget.ES2022 })

/** The agent on that Mac: a box that echoes, a turn, and, when asked for, a permission question in it. */
export class Agent {
    prompts: string[] = []
    enters = 0
    draft = ''
    busy = false
    turnMs = 3_000
    /** A permission question comes this long into the turn. */
    asksAfterMs = 0
    menu = false
    menuAnswered = 0
    said: string[] = []
    out: (data: string) => void = () => {}

    screen(): string {
        const body = this.said.slice(-8)
        if (this.menu) return `\x1b[?2004h\x1b[2J\x1b[H${[...body, RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\r\n')}`
        if (this.busy) body.push('', '✻ Galloping… (2s · ↓ 12 tokens · esc to interrupt)')
        const rows = [...body, '', RULE, `❯ ${this.draft}`, RULE, '  ? for shortcuts']
        return `\x1b[?2004h\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[${rows.length - 2};${3 + this.draft.length}H`
    }

    private later(ms: number, change: () => void): void {
        setTimeout(() => { change(); this.out(this.screen()) }, ms)
    }

    input(data: string): void {
        for (const part of data.replace(/\x1b\[20[01]~/g, '').split(/(\r)/)) {
            if (part !== '\r') {
                if (!this.menu) this.draft += part
                continue
            }
            this.enters++
            if (this.menu) {
                this.menu = false
                this.menuAnswered++
                continue
            }
            if (!this.draft.trim()) continue
            this.prompts.push(this.draft)
            this.said.push(`❯ ${this.draft}`)
            this.draft = ''
            this.busy = true
            const turn = this.prompts.length
            if (this.asksAfterMs) this.later(this.asksAfterMs, () => { this.busy = false; this.menu = true })
            else this.later(this.turnMs, () => { this.busy = false; this.said.push(`⏺ ANSWER ${turn}`) })
        }
        this.out(this.screen())
    }
}

/** That Mac's ptys, as its terminal daemon answers for them, and the pipe to it. */
export class Mac {
    readonly agent = new Agent()
    /** The session's shell there: its incarnation, null once it ended. */
    gen: string | null = 'p1'
    /** Every incarnation a kill ended. */
    readonly killed: string[] = []
    /** Lists are answered: a daemon that hangs answers none. */
    answersLists = true
    opened = 0
    lateMs = 0
    private stopped = false
    private held: (() => void)[] = []
    private pipe: Duplex | null = null

    private pass(run: () => void): void {
        if (this.stopped) this.held.push(run)
        else if (this.lateMs) setTimeout(run, this.lateMs / 2)
        else run()
    }

    /** Nothing gets through either way. */
    stop(): void { this.stopped = true }
    /** What was held arrives. */
    resume(): void {
        this.stopped = false
        for (const run of this.held.splice(0)) run()
    }
    /** ssh gives up: what it held is lost, and the next connection works. */
    cut(): void {
        this.held.length = 0
        this.stopped = false
        this.pipe?.destroy()
    }

    open(): Duplex {
        this.opened++
        const { agent } = this
        const say = (m: unknown): void => this.pass(() => { if (!pipe.destroyed) pipe.push(JSON.stringify(m) + '\n') })
        const attached = (): object => ({ pid: 70, gen: this.gen, snapshot: agent.screen(), cols: 90, rows: 24, exited: null })
        const listen = (): void => {
            const { gen } = this
            agent.out = (data) => say({ t: 'output', id: SESSION, gen, data })
        }
        const handle = (m: any): void => {
            const reply = (rest: object): void => say({ t: 'reply', rid: m.rid, ok: true, ...rest })
            // ssh takes a while to connect: never within the turn that asked
            if (m.t === 'hello') return void setImmediate(say, { t: 'hello', ok: true, protocol: m.protocol, pid: 7, generation: 'g1', features: ['meta', 'foreign', 'host-sessions', 'mouse-encoding'] })
            if (m.t === 'list') return this.answersLists ? reply({ terminals: this.gen ? [{ id: SESSION, pid: 70, cols: 90, rows: 24, exited: null, gen: this.gen }] : [] }) : undefined
            if (m.t === 'attach' && this.gen) {
                listen()
                return reply({ attach: attached() })
            }
            if (m.t === 'attach') return say({ t: 'reply', rid: m.rid, ok: false, error: 'unknown_terminal' })
            if (m.t === 'spawn') {
                this.gen = m.gen
                listen()
                return reply({ pid: 70 })
            }
            if (m.gen !== undefined && m.gen !== this.gen) return
            if (m.t === 'input') return agent.input(m.data)
            if (m.t === 'kill' && this.gen) {
                this.killed.push(this.gen)
                this.gen = null
            }
        }
        const pipe: Duplex = new Duplex({
            read() {},
            write: (chunk, _encoding, done) => {
                for (const line of chunk.toString().split('\n').filter(Boolean)) this.pass(() => handle(JSON.parse(line)))
                done()
            }
        })
        pipe.on('error', () => undefined)
        this.pipe = pipe
        return pipe
    }
}

const marker = (state: string): string => `\x1b]6973;climanager-remote;${state}\x07`
const ended: (() => void)[] = []
/** For `afterEach`: the clock of `skipWaits` ends with the test, so nothing is waited for. */
export function endSilentMacs(): void {
    for (const end of ended.splice(0)) end()
}

/** `tmux`: the session runs behind ssh and tmux in a terminal of this Mac instead of in the other Mac's daemon; `kept`: in this Mac's own daemon. */
export async function appWithRemote(options: { tmux?: boolean | 'kept'; mac?: Mac } = {}) {
    const mac = options.mac ?? new Mac()
    const { agent } = mac
    const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' }, { transport: { describe: HOST, open: () => mac.open() } })
    const tm = new TerminalManager() as any
    const mirror = new TerminalMirror(tm)
    tm.setHistoryProvider({ prepare: async () => {}, snapshot: async () => null, clear() {}, adopt: (id: string, copy: any) => mirror.adopt(id, { cols: copy.cols, rows: copy.rows }, copy.data, copy.title ?? null) })
    const dir = mkdtempSync(path.join(os.tmpdir(), 'silent-mac-'))
    const host = { target: HOST, hostId: 'h-mini', name: 'Mini' }
    /** Another ssh than the daemon's pipe gets through: that Mac's Control API, and `ps` there. */
    const otherSsh = { answers: true }
    const catalogOf = (name: string, hosts: object[], call: (request: any) => Promise<unknown>): HostCatalog => new HostCatalog({
        dir: path.join(dir, name), hosts: () => hosts, call: (_host: unknown, request: any) => call(request), visible: () => true, sessionsHere: () => [],
        ownRows: () => [], macName: () => name, dismissed: () => [], onChange() {}, now: () => Date.now()
    } as never)
    const theirs = catalogOf('Mini', [], async () => { throw new Error('asks no one') })
    const catalog = catalogOf('June', [host], async (request) => {
        if (!otherSsh.answers) {
            await wait(30_000)
            throw new Error('did not answer within 30 s')
        }
        return { status: 200, body: Buffer.from(JSON.stringify(theirs.answer(JSON.parse(request.body!.toString())))) }
    })
    const remoteSessions = new RemoteSessions({ dir: path.join(dir, 'rs'), sshBinary: '/usr/bin/false' })
    const data: Record<string, any> = { workspaces: [{ id: 'w', name: 'w', path: os.tmpdir(), sessions: [{
        id: SESSION, name: 'work', type: 'regular', cwd: os.tmpdir(), cliToolName: 'claude', role: 'work',
        remote: { host: HOST, command: 'claude', ...(options.tmux ? {} : { via: 'daemon' }) }
    }] }] }
    const stored = structuredClone(data.workspaces[0].sessions)
    const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
    const sessionById = (id: string) => (data.workspaces as Workspace[])[0].sessions.find((s) => s.id === id)
    const scope: Record<string, unknown> = {
        terminalManager: tm, hostCatalog: catalog, remoteSessions, sessionById, path, os, process, openedByMeta: () => ({}),
        PtyDaemonClient: function () { return client }, ptyDaemonPaths, remoteDaemonBridge: null, sshBridgeTransport: () => null, remoteSshBinary: '',
        awaitsRemoteAgent: () => false, REMOTE_AGENT_STARTING: 'starting'
    }
    const refusal = new Function(...Object.keys(scope), wiring)(...Object.values(scope)) as (id: string) => string | null
    tm.onRemoteConnection = (id: string, connected: boolean) => remoteSessions.noteDaemonConnection(id, connected)
    tm.events.on('output', (id: string, output: string) => { if (options.tmux) remoteSessions.noteOutput(id, output) })

    const wakes: any[] = []
    /** What the app wrote down as sent by a program, and by which: a text it does not know of reads as the person's. */
    const noted: { text: string; caller?: string; client?: string }[] = []
    const notedAt: number[] = []
    const checklist = { id: 'c', title: 'c', items: [{ id: 'i', text: 'Pick', createdAt: 0, assignee: { kind: 'session', id: SESSION }, status: 'working', ask: { text: 'q', at: 1 }, answer: { id: 'a1', text: 'blue', at: 2, client: 'app' } }] }
    const service = new ControlApiService({
        store, terminals: tm, mirror, hookStatus: () => null, relations: { forget() {}, recordOpened() {}, list: () => [] }, broadcast() {},
        remoteInputRefusal: refusal, remoteConnection: (id: string) => remoteSessions.infos()[id], noteApiInput: (_id: string, text: string, origin: { caller?: string; client?: string }, at: number) => { noted.push({ text, ...origin }); notedAt.push(at) },
        remoteForegroundReader: async (_id: string, ms: number) => {
            if (otherSsh.answers) return 'program'
            await wait(ms)
            return null
        },
        checklists: { get: () => checklist, items: () => [], noteAnswerWake: (_list: string, _item: string, wake: unknown) => wakes.push(wake) }
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ cwd: os.tmpdir(), cliToolName: 'claude', remoteHost: 'Mini' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' } as never),
        mirror, hasTerminal: (id: string) => tm.hasTerminal(id), awaitsNewShell: (id: string) => tm.awaitsNewShell(id),
        writeInput: (id: string, keys: string) => tm.hasTerminal(id) && tm.writeInput(id, keys), attachedPty: (id: string) => tm.attachedPty(id),
        inputRefusal: refusal, agentProcess: async () => 'remote', agentAgeSeconds: async () => null, shellAgeSeconds: async () => null, onChange() {},
        type: (id: string, text: string, allowed: any, kind: any, rest: any) => service.typeForChat(id, text, allowed, kind, rest)
    } as unknown as ConversationServiceDeps)

    let looks = true
    const every = async (run: () => Promise<void>): Promise<void> => {
        while (looks) {
            await run()
            await wait(10_000)
        }
    }
    catalog.load()
    if (options.tmux) {
        let print: (output: string) => void = () => {}
        const passes = { on: true }
        const held: (() => void)[] = []
        const pty = { pid: 1, write: (keys: string) => { const go = () => agent.input(keys); if (passes.on) go(); else held.push(go) }, onData: (listen: typeof print) => { print = listen }, onExit() {}, kill() {}, resize() {} }
        agent.out = (output) => { const go = () => print(output); if (passes.on) go(); else held.push(go) }
        mac.stop = () => { passes.on = false }
        mac.resume = () => { passes.on = true; for (const go of held.splice(0)) go() }
        // the launcher says so itself when its ssh ends, a second before it tries again
        mac.cut = () => { held.length = 0; print(`\r\nConnection to ${HOST} closed.\r\n${marker('waiting:1')}`) }
        remoteSessions.launchCommand(SESSION, { host: HOST, command: 'claude' })
        tm.registerPty(SESSION, pty, 90, 24, options.tmux !== 'kept')
        print(marker('connecting') + marker('connected') + agent.screen())
    } else {
        await tm.attachView(SESSION, '~', 90, 24)
        remoteSessions.noteDaemonConnection(SESSION, true)
        // HostSessions' look at one host, and the catalog's own
        void every(async () => {
            let isDown = false
            const live = await tm.listRemoteDaemon(HOST).catch(() => { isDown = true; return null })
            catalog.noteDaemon(host.hostId, isDown ? 'down' : live === null ? 'unsupported' : 'ok')
        })
        void every(() => catalog.tick())
    }
    const quit = (): void => {
        looks = false
        client.disconnect()
    }
    ended.push(() => {
        quit()
        rmSync(dir, { recursive: true, force: true })
    })
    await wait(1_000)
    await mirror.flush(SESSION)
    expect(mirror.inputBox(SESSION)?.typed, 'the agent waits for input').toBe('')
    const refused = (error: any) => ({ refused: error.code, written: error.details?.written })
    return {
        mac, agent, client, tm, mirror, service, chat, noted, notedAt, otherSsh, refusal, quit,
        /** Nothing gets there any more, over any ssh. */
        silence: (): void => { mac.stop(); otherSsh.answers = false },
        back: (): void => { mac.resume(); otherSsh.answers = true },
        sshEnds: (): void => { mac.cut(); otherSsh.answers = true },
        close: () => service.closeSessionUnlessDraft(SESSION).then(() => 'closed', refused),
        /** The session is there again under its id, and its terminal opens. */
        reopen: async (): Promise<void> => {
            data.workspaces[0].sessions = structuredClone(stored)
            await tm.attachView(SESSION, '~', 90, 24)
            remoteSessions.noteDaemonConnection(SESSION, client.connected)
        },
        person: (keys: string): boolean => tm.writeInput(SESSION, keys),
        screen: async (): Promise<string> => { await mirror.flush(SESSION); return mirror.screen(SESSION).join('\n') },
        api: (input: Record<string, unknown>) => service.sendInput(SESSION, input as never).then((r) => ({ submitted: r.submitted !== false }), refused),
        mcpWait: () => service.sendInputAndWait(SESSION, { text: 'do it' } as never, 60_000, new AbortController().signal).then((r) => ({ submitted: r.submitted !== false }), refused),
        answer: async () => {
            await (service as any).finishWakeAfterAnswer('c', 'i', checklist.items[0], 1, 'app')
            return wakes.at(-1)
        },
        notice: () => chat.deliverNotice(SESSION, '[Notice] do it', 0)
    }
}
export type RemoteApp = Awaited<ReturnType<typeof appWithRemote>>
