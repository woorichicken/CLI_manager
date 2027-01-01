import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import ts from 'typescript'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { CronStore } from '../../src/main/CronStore'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { ScreenWipeGuard } from '../../src/main/screenWipeGuard'
import { batchRemoteConversations, RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { preferredSessionView } from '../../src/shared/agentCommand'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as remoteResume from '../../src/main/remoteResume'
import { RemoteStateScanner } from '../../src/shared/remoteSession'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { REPO_ROOT } from './helpers'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

/**
 * T844 — input for the agent while this app starts a session's shell again on another Mac: until the agent is seen there,
 * the Control API, a Loop and Autocron are refused (409, nothing typed), and the agent's command still goes in. What the
 * person types goes in, and the command does not. Sessions with no command, of another Mac or of this one are never refused.
 *
 * The real TerminalManager, TerminalMirror, ControlApiService, CronService, RemoteSessions and RemoteTranscripts, joined by
 * index.ts' own lines (read from the file: it cannot be loaded without Electron). The daemon and ssh are doubles.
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

const SESSION = 's'
const CONVERSATION = '84084084-0000-4000-8000-000000000001'
const RESUME = `claude --resume ${CONVERSATION}\n`
/** The waits of index.ts' own lines run this much faster: 500 ms between two looks is 50. */
const FASTER = 10
const LOOK_MS = 500 / FASTER

const entry = readFileSync(path.join(REPO_ROOT, 'src/main/index.ts'), 'utf8')
function lines(from: string, to: string): string {
    const start = entry.indexOf(from)
    const end = entry.indexOf(to, start + from.length)
    if (start < 0 || end < 0) throw new Error(`index.ts has no «${from}» … «${to}»`)
    return entry.slice(start, end)
}
const wiring = ts.transpile([
    lines('const remoteTranscripts = new RemoteTranscripts(', 'for (const session of'),
    lines('const remoteStarts =', 'const allSessionIds ='),
    lines('const remoteRefusal =', 'const workspaceNameOf ='),
    lines('terminalManager.onRemoteConnection =', "// This Mac's own daemon"),
    lines("terminalManager.events.on('output', (id: string, data: string) =>", 'const remoteTranscripts = new RemoteTranscripts('),
    lines("ipcMain.handle('get-remote-launch-command'", '    ipcMain.handle('),
    'return { remoteTranscripts, remoteRefusal, remoteStarts }'
].join('\n'), { target: ts.ScriptTarget.ES2022 })

type Front = 'shell' | 'busy' | 'silent'

/** The other Mac: its daemon's ptys, what was typed into each, and what ssh there would say. */
class OtherMac {
    readonly ptys = new Map<string, { gen: string; pid: number }>()
    readonly writes: { gen: string; data: string }[] = []
    front: Front = 'shell'
    /** The front once the command was typed. */
    afterCommand: Front = 'busy'
    agent: string | null = null
    /** The command line of what is in front, when no conversation was found. */
    fresh: string | null = null
    opencode: string | null = null
    /** Asked again after the first answer, OpenCode's store is sent whole. */
    snapshot = false
    samePid = false
    looks = 0
    unheard = false
    daemon = 'daemon-1'
    /** The launcher's last marker, as this Mac's terminal daemon keeps it for whoever attaches. */
    remote: { state: string; retryIn?: number; everConnected: boolean; at: number } | null = null
    private made = 0

    client(): any {
        const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' }) as any
        client.features = ['host-sessions', 'foreign', 'mouse-encoding']
        client.daemon = { generation: this.daemon, pid: 1 }
        client.closeConnection = () => { client.daemon = null }
        Object.defineProperty(client, 'connected', { get: () => client.daemon !== null })
        client.connectExisting = client.ensure = client.connectOrReclaim = async () => {
            if (this.unheard) throw Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })
            client.daemon ??= { generation: this.daemon, pid: 1 }
        }
        client.abandonedIds = () => new Set()
        client.request = async (m: any) => {
            if (m.t === 'list') return { ok: true, terminals: [...this.ptys].map(([id, p]) => ({ exited: false, id, ...p, cols: 80, rows: 24 })) }
            if (m.t === 'spawn') {
                this.ptys.set(m.id, { gen: m.gen, pid: this.samePid ? 101 : 100 + ++this.made })
                return { ok: true, pid: this.ptys.get(m.id)!.pid }
            }
            const held = this.ptys.get(m.id)
            return held ? { ok: true, attach: { id: m.id, ...held, cols: 80, rows: 24, snapshot: '', ...(this.remote ? { remote: this.remote } : {}) } } : { ok: false, error: 'unknown_terminal' }
        }
        client.send = (m: any) => {
            if (m.t === 'input' && this.ptys.get(m.id)?.gen === m.gen) {
                this.writes.push({ gen: m.gen, data: m.data })
                if (m.data.endsWith('\n')) this.front = this.afterCommand
            }
            return true
        }
        return client
    }

    /** Answers about conversations wait for `release`: what was true when they were asked. */
    hold = false
    private held: (() => void)[] = []

    answer(script: string): Promise<Buffer | null> {
        const said = this.ssh(script)
        if (!this.hold || !script.includes('__CLIM_SYNC_')) return Promise.resolve(said)
        return new Promise((resolve) => this.held.push(() => resolve(said)))
    }

    waiting = (): number => this.held.length

    release(): void {
        this.hold = false
        for (const answer of this.held.splice(0)) answer()
    }

    /** What `RemoteTranscripts` gets for the script it runs there. */
    ssh(script: string): Buffer | null {
        const front = /__CLIM_FRONT_\w+__/.exec(script)?.[0]
        if (front) {
            this.looks++
            return this.front === 'silent' ? null : Buffer.from(`${front} ${this.front}\n`)
        }
        const sync = /__CLIM_SYNC_\w+__/.exec(script)![0]
        if (this.opencode) return Buffer.from(`${sync}\n@@ ${SESSION} opencode ${this.opencode} ${this.snapshot ? '2 0 2 a1\n{}' : '0 0 0 a1'}\n`)
        if (this.agent) return Buffer.from(`${sync}\n@@ ${SESSION} claude ${this.agent} 0 0 0 -\n`)
        const inFront = `-zsh\n${this.fresh ?? ''}`
        return Buffer.from(`${sync}\n@@ ${SESSION} - - ${inFront.length} 0 ${inFront.length} -\n${inFront}`)
    }
}

type Kind = 'resume' | 'own' | 'codex' | 'server' | 'shell' | 'hostOwned' | 'local' | 'tmux' | 'tmuxServer' | 'tmuxShell'

const remoteOf: Record<Kind, TerminalSession['remote']> = {
    resume: { host: 'mini', via: 'daemon', command: 'claude', conversation: { agent: 'claude', id: CONVERSATION } },
    own: { host: 'mini', via: 'daemon', command: 'claude --model haiku' },
    codex: { host: 'mini', via: 'daemon', command: 'codex' },
    server: { host: 'mini', via: 'daemon', command: 'npm run dev' },
    shell: { host: 'mini', via: 'daemon' },
    hostOwned: { host: 'mini', via: 'daemon', command: 'claude', hostOwned: true } as TerminalSession['remote'],
    local: undefined,
    tmux: { host: 'mini', command: 'claude' },
    tmuxServer: { host: 'mini', command: 'npm run dev' },
    tmuxShell: { host: 'mini', conversation: { agent: 'claude', id: CONVERSATION } }
}

function app(kind: Kind, own?: string) {
    const mac = new OtherMac()
    const tm = new TerminalManager() as any
    const mirror = new TerminalMirror(tm)
    const client = mac.client()
    tm.setHistoryProvider({ prepare: async () => {}, snapshot: async () => null, clear() {}, adopt: async () => {} })
    if (remoteOf[kind]?.via !== 'daemon') tm.setPtyDaemon(client, { spawnNew: true })
    else tm.setRemoteDaemons({ client: () => client, route: () => ({ target: 'mini', meta: { name: 'work', from: 'this Mac' }, ...(kind === 'hostOwned' ? { attachOnly: true } : {}) }) })
    const remote = own ? { ...remoteOf[kind]!, command: own } : remoteOf[kind]
    const data: Record<string, any> = {
        workspaces: [{ id: 'w', name: 'w', path: os.tmpdir(), sessions: [{ id: SESSION, name: 'work', type: 'regular', cwd: os.tmpdir(), ...(remote ? { remote } : {}) }] }]
    }
    const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
    let lookups = 0
    const sessionById = (id: string): TerminalSession | undefined => {
        lookups++
        return (data.workspaces as Workspace[])[0].sessions.find((s) => s.id === id)
    }
    class Transcripts extends RemoteTranscripts {}
    Object.assign(Transcripts.prototype, { run: (_host: string, script: string) => mac.answer(script) })
    const cliSessionTracker = new CLISessionTracker()
    cliSessionTracker.setAliases({ cc: 'claude --verbose' })
    const handlers: Record<string, (event: unknown, id: string) => Promise<string | undefined>> = {}
    const remoteSessions = new RemoteSessions({ dir: mkdtempSync(path.join(os.tmpdir(), 't844-')) })
    const scope: Record<string, unknown> = {
        ...remoteResume,
        terminalManager: tm, terminalMirror: mirror, remoteSessions, store, sessionById, statSync: () => ({ size: 1 }), path, os, process,
        remoteSshControlDir: path.join(os.tmpdir(), 't844-ssh'), RemoteTranscripts: Transcripts,
        batchRemoteConversations, preferredSessionView, storedWorkspaces: () => store.get('workspaces'), remoteBots: { botOf: () => undefined }, app: { getPath: () => path.join(os.tmpdir(), 't844-none') },
        broadcast: () => {}, ptyPidOf: () => 1, cliSessionTracker, conversationService: { isWatched: () => false }, hostCatalog: { inputRefusal: () => null },
        ipcMain: { handle: (name: string, handler: (event: unknown, id: string) => Promise<string | undefined>) => { handlers[name] = handler } },
        setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / FASTER)
    }
    const { remoteTranscripts, remoteRefusal, remoteStarts } = new Function(...Object.keys(scope), wiring)(...Object.values(scope)) as {
        remoteTranscripts: RemoteTranscripts
        remoteRefusal: (id: string) => string | null
        remoteStarts: Map<string, remoteResume.RemoteStart>
    }
    const service = new ControlApiService({
        store, terminals: tm, mirror, hookStatus: () => null, relations: { forget() {}, recordOpened() {} }, checklists: { items: () => [] }, broadcast() {}, remoteInputRefusal: remoteRefusal,
        remoteConnection: (id: string) => remoteSessions.infos()[id]
    } as unknown as ControlApiDeps)
    let now = Date.now()
    const cronStore = new CronStore(store as never)
    const crons = new CronService({
        store: cronStore,
        now: () => now,
        loops: () => ({
            projects: [{ id: 'loop', name: 'loop', path: os.tmpdir(), sourceWorkspaceId: 'w', createdAt: 0 }],
            sessions: [{ id: 'run', loopProjectId: 'loop', terminalId: SESSION, status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 0 }]
        }),
        typeIntoLoop: (id: string, prompt: string, pty: unknown) => service.typeIntoLoop(id, prompt, undefined, pty),
        hasTerminal: (id: string) => tm.hasTerminal(id), attachedPty: (id: string) => tm.attachedPty(id), loopRefusal: async () => null,
        bots: { exists: () => true, wake: async (_: string, text: string) => ({ status: 'typed', sessionId: SESSION, promptSent: await service.sendInput(SESSION, { text }).then(() => true) }) },
        ensureMainWindow: async () => {}, apiOn: () => true, notify() {}, focusSession: () => true, openSession: async () => { throw new Error('not here') }
    } as unknown as CronServiceDeps)
    const { routes } = new ControlApiServer({ store, service, crons, appVersion: 'test' } as never) as unknown as {
        routes: { method: string; pattern: RegExp; handler: (call: unknown) => Promise<any> }[]
    }
    const post = (url: string, body: Record<string, unknown> = {}, cron = ''): Promise<any> => {
        const route = routes.find((r) => r.method === 'POST' && r.pattern.test(url))!
        return Promise.resolve().then(() => route.handler({ params: { cron }, body, query: new URLSearchParams(), forwarded: false })).catch((error) => error)
    }
    let jobs = 0
    const job = (mode: 'attach' | 'bot') => ({ name: `job ${++jobs}`, schedule: '* * * * *', mode, prompt: 'go on', ...(mode === 'attach' ? { loopProjectId: 'loop' } : { bot: 'keeper' }) })
    return {
        mac, tm, client, service, remoteTranscripts, refusal: remoteRefusal,
        state: () => service.getSession(SESSION).state,
        sessions: () => (data.workspaces as Workspace[])[0].sessions,
        shell: () => remoteStarts.get(SESSION)!.shell!,
        /** Session rows read from the stored settings while `look` runs. */
        lookupsIn: (look: () => unknown) => {
            const before = lookups
            look()
            return lookups - before
        },
        /** This client stops following the pty without its exit code (T548), and finds the same shell still running there. */
        loseTrack: async () => {
            const lost = tm.terminals.get(SESSION)
            lost.emitExit({ exitCode: -1 })
            await expect.poll(() => tm.terminals.get(SESSION) ?? lost, { intervals: [1] }).not.toBe(lost)
            const found = tm.terminals.get(SESSION)
            expect([found.gen, found.pid]).toEqual([lost.gen, lost.pid])
        },
        /** The view opens the session: a new shell, or the one that runs there. The app's own start then asks for the command. */
        open: () => tm.attachView(SESSION, os.tmpdir(), 80, 24),
        /** What the view does half a second after it opened the shell. */
        viewStarts: async () => {
            const command = await handlers['get-remote-launch-command'](null, SESSION)
            if (command) tm.writeInput(SESSION, command + '\n', 'startup')
        },
        /** The other Mac's terminal host restarts, and the person presses Enter here. */
        lose: async () => {
            mac.unheard = true
            const lost = [...client.ptys.values()]
            client.daemon = null
            client.ptys.clear()
            await client.recover(lost, mac.daemon)
            expect(tm.awaitsNewShell(SESSION)).toBe(true)
            mac.unheard = false
            mac.daemon = 'daemon-2'
            mac.ptys.clear()
            mac.writes.length = 0
        },
        reconnect: async () => {
            const lost = [...client.ptys.values()]
            client.daemon = null
            client.ptys.clear()
            for (const pty of lost) pty.away = true
            client.onConnection?.(false)
            await client.recover(lost, mac.daemon)
            client.onConnection?.(true)
            await expect.poll(() => lost.some((pty) => pty.reattaching), { intervals: [5] }).toBe(false)
        },
        /** What the terminal prints: the launcher's and the host's markers, then the agent's screen. */
        prints: async (data: string) => {
            tm.events.emit('output', SESSION, data)
            await mirror.flush(SESSION)
        },
        person: (data: string) => tm.writeInput(SESSION, data, 'direct'),
        api: (input: Record<string, unknown>) => service.sendInput(SESSION, input as never).then(() => 'sent', (error) => error),
        typed: () => mac.writes.map((w) => w.data),
        saved: () => sessionById(SESSION)!.remote!.conversation?.id,
        /** Autocron's minute comes. */
        scheduled: async (mode: 'attach' | 'bot') => {
            const made = crons.create(job(mode) as never, 'app')
            if (!made.ok) throw new Error(made.message)
            now += 61_000
            await crons.tick()
            return cronStore.lastRun(made.cron.id)
        },
        manual: async (mode: 'attach' | 'bot') => {
            const made = crons.create(job(mode) as never, 'app')
            if (!made.ok) throw new Error(made.message)
            return { answer: await post(`/v1/crons/${made.cron.id}/run`, {}, made.cron.id), run: cronStore.lastRun(made.cron.id) }
        },
        createAndRun: (mode: 'attach' | 'bot') => post('/v1/crons', { ...job(mode), runNow: true })
    }
}
type App = ReturnType<typeof app>

const text = (value: string) => ({ text: value, submit: false })
const refused = { status: 409, details: { written: false }, message: expect.stringMatching(/again/i) }
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The two ways this app starts a shell there and then types the agent's command. */
const ways: { name: string; start: (a: App) => Promise<void> }[] = [
    {
        name: 'Enter after the host restarted',
        start: async (a) => {
            await a.open()
            await a.lose()
            a.person('\r')
            await expect.poll(() => a.tm.awaitsNewShell(SESSION) || !a.tm.hasTerminal(SESSION), { intervals: [1] }).toBe(false)
        }
    },
    {
        name: 'the app starts',
        start: async (a) => {
            await a.open()
            void wait(LOOK_MS).then(() => a.viewStarts())
        }
    }
]
const command = (kind: Kind): string => (kind === 'resume' ? RESUME : `${remoteOf[kind]!.command}\n`)
const commandTyped = (a: App, kind: Kind = 'resume') => expect.poll(() => a.typed(), { intervals: [5], timeout: 3000 }).toContain(command(kind))

for (const way of ways) {
    for (const kind of ['resume', 'own'] as const) {
        test(`T844 ${way.name} (${kind}): nothing for the agent reaches the shell before it is seen, and its command goes in`, async () => {
            const a = app(kind)
            await way.start(a)
            expect(a.typed()).toEqual([])
            const all = async (when: string): Promise<void> => {
                expect.soft(await a.api(text('hello')), `${when}: text`).toMatchObject(refused)
                expect.soft(await a.api({ keys: ['down'] }), `${when}: a key`).toMatchObject(refused)
                expect.soft(await a.api({ keys: ['enter'] }), `${when}: Enter`).toMatchObject(refused)
            }
            await all('at once')
            await commandTyped(a, kind)
            await all('the command was typed')
            expect(a.typed()).toEqual([command(kind)])

            a.mac.agent = CONVERSATION
            await a.remoteTranscripts.tick()
            expect(await a.api(text('hello'))).toBe('sent')
            expect(a.typed()).toEqual([command(kind), 'hello'])
        })
    }

    for (const mode of ['attach', 'bot'] as const) {
        test(`T844 ${way.name}: ${mode === 'attach' ? 'a Loop job' : 'a bot job'} is refused too, by its minute and by hand`, async () => {
            const a = app('resume')
            await way.start(a)
            const run = await a.scheduled(mode)
            expect.soft(run).toMatchObject({ trigger: 'scheduled', status: 'failed', note: expect.stringMatching(/again/i) })
            const manual = await a.manual(mode)
            expect.soft(manual.answer).toMatchObject(refused)
            expect.soft(manual.run).toMatchObject({ trigger: 'manual', status: 'failed', note: expect.stringMatching(/again/i) })
            const made = await a.createAndRun(mode)
            expect.soft(JSON.stringify(made), 'the job that was made is told, with its refused run').toMatch(/"status":"failed".*again/i)
            await commandTyped(a)
            expect(a.typed()).toEqual([RESUME])
        })
    }

    test(`T844 ${way.name}: a program in front that is not the agent ends nothing`, async () => {
        const a = app('resume')
        await way.start(a)
        await commandTyped(a)
        await a.remoteTranscripts.tick()
        await wait(LOOK_MS * 4)
        expect(a.mac.front).toBe('busy')
        expect(await a.api(text('hello'))).toMatchObject(refused)
        expect(a.typed()).toEqual([RESUME])
    })

    test(`T844 ${way.name}: a command that ended leaves a shell, and input goes there again`, async () => {
        const a = app('resume')
        a.mac.afterCommand = 'shell'
        await way.start(a)
        await commandTyped(a)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await expect.poll(() => a.api(text('later')), { intervals: [LOOK_MS] }).toBe('sent')
        expect(a.typed()).toEqual([RESUME, 'later'])
    })

    test(`T844 ${way.name}: a program the profile opened is waited for, then nothing is typed and input goes in`, async () => {
        const a = app('resume')
        a.mac.front = 'busy'
        await way.start(a)
        await expect.poll(() => a.mac.looks, { intervals: [5] }).toBeGreaterThan(2)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await expect.poll(() => a.api(text('later')), { intervals: [LOOK_MS] }).toBe('sent')
        await wait(LOOK_MS * 3)
        expect(a.typed()).toEqual(['later'])
    })

    test(`T844 ${way.name}: the shell ending ends it`, async () => {
        const a = app('resume')
        await way.start(a)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        a.tm.events.emit('exited', SESSION, { by: 'program', exitCode: 0 })
        expect(await a.api(text('hello'))).toMatchObject({ status: 409, code: 'exited', message: expect.stringContaining('Close it and open a new one') })
        a.tm.hostLost.add(SESSION)
        expect(await a.api(text('hello')), 'lost with its host: Enter brings it back').toMatchObject({ status: 409, code: 'exited', message: expect.stringContaining('press Enter in its terminal') })
        expect((a.tm.inputMark(SESSION) as string).endsWith(' 0'), 'the same pty, nothing typed').toBe(true)
    })

    test(`T844 ${way.name}: 20 seconds at most, also when the other Mac answers nothing`, async () => {
        const a = app('resume')
        a.mac.front = 'silent'
        await way.start(a)
        const real = Date.now
        const at = real()
        try {
            Date.now = () => real() + 19_000
            expect(await a.api(text('hello'))).toMatchObject(refused)
            Date.now = () => real() + 20_001
            expect(await a.api(text('hello')), `${real() - at} ms later`).toBe('sent')
        } finally {
            Date.now = real
        }
        expect(a.typed()).toEqual(['hello'])
    })

    for (const kind of ['resume', 'own'] as const) {
        test(`T844 ${way.name} (${kind}): the person's first key goes in, and the command is not typed behind it`, async () => {
            const a = app(kind)
            await way.start(a)
            a.person('l')
            await wait(LOOK_MS * 6)
            expect(a.typed()).toEqual(['l'])
            expect(await a.api(text('s'))).toBe('sent')
        })
    }

    test(`T844 ${way.name}: the person types after the command: input is no longer refused`, async () => {
        const a = app('resume')
        await way.start(a)
        await commandTyped(a)
        a.person('y')
        expect(await a.api(text('es'))).toBe('sent')
        expect(a.typed()).toEqual([RESUME, 'y', 'es'])
    })

    test(`T844 ${way.name}: the connection drops and comes back to the same shell: still refused, and the command goes in once`, async () => {
        const a = app('resume')
        await way.start(a)
        await a.reconnect()
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await commandTyped(a)
        await wait(LOOK_MS * 4)
        expect(a.typed()).toEqual([RESUME])
    })

    test(`T844 ${way.name}: the connection drops as the command goes out: it is not typed later, and input goes in once back`, async () => {
        const a = app('resume')
        const write = a.tm.writeInput.bind(a.tm)
        let taken: boolean | undefined
        a.tm.writeInput = (id: string, data: string, source?: string) => {
            if (source !== 'startup') return write(id, data, source)
            a.client.daemon = null
            a.mac.front = 'silent'
            return (taken = write(id, data, source))
        }
        await way.start(a)
        await expect.poll(() => taken, { intervals: [5] }).toBe(false)
        await a.reconnect()
        expect(await a.api(text('hello'))).toBe('sent')
        await wait(LOOK_MS * 4)
        expect(a.typed()).toEqual(['hello'])
    })

    test(`T844 ${way.name}: a new Codex, whose conversation comes with its first message, takes input once it is in front`, async () => {
        const a = app('codex')
        await way.start(a)
        await commandTyped(a, 'codex')
        expect(await a.api(text('hello'))).toMatchObject(refused)
        a.mac.fresh = 'codex'
        await a.remoteTranscripts.tick()
        expect(await a.api(text('hello'))).toBe('sent')
    })

    for (const [own, front] of [
        ['codex', 'codex'], ['codex', 'node /opt/bin/codex\n/v/codex-aarch64-apple-darwin'], ['codex --model x', 'codex --model x'],
        ['codex "fix  the bug; then run it"', 'node /opt/bin/codex fix  the bug; then run it'], [`codex resume ${CONVERSATION}`, `codex resume ${CONVERSATION}`],
        ['opencode', 'opencode.exe'], ['node /opt/bin/opencode', 'opencode'], ['export A=1; opencode --prompt "please run it"', 'bun /opt/bin/opencode --prompt please run it'],
        ['cd repo && env X=1 claude -w mcp', 'claude -w mcp'], ['cc -w mcp', 'claude --verbose -w mcp'], ['agy', 'agy']
    ]) {
        test(`T844 ${way.name}: «${own}» in front as «${front.split('\n')[0]}» is the agent once it was typed, not before`, async () => {
            const a = app('own', own)
            await way.start(a)
            a.mac.fresh = front
            await a.remoteTranscripts.tick()
            expect(a.typed()).toEqual([])
            expect(await a.api(text('hello')), 'the same command, run by a start file').toMatchObject(refused)
            await expect.poll(() => a.typed(), { intervals: [5], timeout: 3000 }).toEqual([`${own}\n`])
            await a.remoteTranscripts.tick()
            expect(await a.api(text('hello'))).toBe('sent')
        })
    }

    for (const [own, front] of [
        ['claude', 'claude auth status --json'], ['claude', 'claude -p hello'], ['codex', 'codex completion zsh'], ['codex', 'vim\ncodex app-server'], ['codex', 'vim codex'],
        ['codex', 'opencode'], ['codex "fix it"', 'codex'], ['opencode', 'opencode --version'], ['opencode', 'opencode serve']
    ]) {
        test(`T844 ${way.name}: «${front.replace('\n', ' → ')}» in front of «${own}» does not end the wait`, async () => {
            const a = app('own', own)
            await way.start(a)
            a.mac.fresh = front
            await a.remoteTranscripts.tick()
            expect(await a.api(text('hello')), 'before the command').toMatchObject(refused)
            await expect.poll(() => a.typed(), { intervals: [5], timeout: 3000 }).toEqual([`${own}\n`])
            await a.remoteTranscripts.tick()
            expect(await a.api(text('hello')), 'after the command').toMatchObject(refused)
        })
    }

    for (const own of [
        'claude --worktree mcp', 'claude -w config', 'claude --resume update', 'cc -w mcp', 'codex fork', 'cd repo && env X=1 claude -w mcp', 'claude 2>/tmp/log', 'codex "fix it',
        'opencode.exe', 'node /opt/bin/opencode', 'bun /opt/bin/opencode', 'agy', 'codex completion zsh', 'opencode serve'
    ]) {
        test(`T844 ${way.name}: «${own}» runs an agent's program: refused`, async () => {
            const a = app('own', own)
            await way.start(a)
            expect(await a.api(text('PROBE'))).toMatchObject(refused)
            await wait(LOOK_MS * 5)
            expect(a.typed()).toEqual([`${own}\n`])
        })
    }

    test(`T844 ${way.name}: an agent's program that prints and ends is refused no longer once the shell is back`, async () => {
        const a = app('own', 'codex completion zsh')
        a.mac.afterCommand = 'shell'
        await way.start(a)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await expect.poll(() => a.api(text('later')), { intervals: [LOOK_MS] }).toBe('sent')
        expect(a.typed()).toEqual(['codex completion zsh\n', 'later'])
    })

    for (const own of ['vim codex', 'echo claude']) {
        test(`T844 ${way.name}: «${own}» runs none: never refused`, async () => {
            const a = app('own', own)
            await way.start(a)
            expect(await a.api(text('PROBE'))).toBe('sent')
        })
    }

    test(`T844 ${way.name}: a command that opens no agent is typed, and nothing is refused`, async () => {
        const a = app('server')
        await way.start(a)
        await commandTyped(a, 'server')
        expect(await a.api(text('rs'))).toBe('sent')
        expect(a.typed()).toEqual(['npm run dev\n', 'rs'])
    })

    test(`T844 ${way.name}: a Chat message that waits its turn stays queued until the agent is there, and goes once`, async () => {
        const a = app('resume')
        let working = true
        let tries = 0
        const conversations = new ConversationService({
            session: () => ({ cwd: '/w', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: {
                screen: () => (working ? ['✻ Working… (3s · esc to interrupt)'] : []), flush: async () => undefined, lastOutputAt: () => 0, outputCount: () => (working ? 1 : 2),
                hasExited: () => false, showsAwaitingInput: () => false, asksQuestion: () => false, inputBox: () => ({ typed: '' }), codexInput: () => null, opencodeInput: () => null
            },
            hasTerminal: () => true, writeInput: () => undefined, onChange: () => undefined,
            type: (id: string, words: string, allowed?: () => boolean) => {
                tries++
                return a.service.typeForChat(id, words, allowed)
            }
        } as unknown as ConversationServiceDeps)
        const inside = conversations as unknown as { pollRound(): Promise<void>; watched: Map<string, { queue: { text: string }[] }>; unsent: Map<string, unknown[]> }
        await way.start(a)
        conversations.subscribe(SESSION)
        expect(await conversations.send(SESSION, 'from the Chat')).toEqual({ status: 'queued' })
        working = false
        await commandTyped(a)
        for (let round = 0; round < 3; round++) await inside.pollRound()
        expect(tries, 'its turn came, and it was refused').toBeGreaterThan(0)
        expect(inside.unsent.get(SESSION) ?? [], 'no «Not sent» row').toEqual([])
        expect(inside.watched.get(SESSION)!.queue.map((item) => item.text)).toEqual(['from the Chat'])
        expect(a.typed()).toEqual([RESUME])

        a.mac.agent = CONVERSATION
        await a.remoteTranscripts.tick()
        await expect.poll(() => a.typed(), { timeout: 10_000 }).toEqual([RESUME, 'from the Chat', '\r'])
        for (let round = 0; round < 3; round++) await inside.pollRound()
        expect(a.typed(), 'once').toEqual([RESUME, 'from the Chat', '\r'])
        expect(inside.unsent.get(SESSION) ?? []).toEqual([])
    })

    test(`T844 ${way.name}: a session with no command is never refused`, async () => {
        const a = app('shell')
        await way.start(a)
        for (const word of ['a', 'b', 'c']) {
            expect(await a.api(text(word))).toBe('sent')
            await wait(LOOK_MS)
        }
        expect(await a.manual('attach')).toMatchObject({ run: { status: 'started' } })
        expect(a.typed().slice(0, 3)).toEqual(['a', 'b', 'c'])
    })
}

const OTHER = '11111111-2222-4333-8444-555555555555'
const answers: { name: string; samePid?: boolean; say: (mac: OtherMac) => void }[] = [
    { name: 'another conversation', say: (mac) => { mac.agent = OTHER } },
    { name: 'the same conversation', say: (mac) => { mac.agent = CONVERSATION } },
    { name: 'another conversation, its pid used again', samePid: true, say: (mac) => { mac.agent = OTHER } },
    { name: 'the same conversation, its pid used again', samePid: true, say: (mac) => { mac.agent = CONVERSATION } },
    { name: 'an agent with no conversation yet, its pid used again', samePid: true, say: (mac) => { mac.fresh = RESUME.trim() } },
    { name: 'an OpenCode snapshot', samePid: true, say: (mac) => { mac.opencode = 'ses_t844late0000000000000000' } }
]
for (const { name, samePid = false, say } of answers) {
    for (const when of ['before', 'after'] as const) {
        test(`T844 a late answer about the shell before (${name}), ${when} the command is typed: dropped`, async () => {
            const a = app('resume')
            a.mac.samePid = samePid
            await a.open()
            say(a.mac)
            // OpenCode answers twice: the first is let through here, its snapshot is the late one
            if (a.mac.opencode) {
                const { answer } = a.mac
                a.mac.answer = function (script) {
                    const said = answer.call(this, script)
                    this.snapshot = this.hold = true
                    return said
                }
            } else a.mac.hold = true
            const asked = a.remoteTranscripts.tick()
            await expect.poll(() => a.mac.waiting(), { intervals: [1] }).toBe(1)
            await a.lose()
            a.person('\r')
            await expect.poll(() => a.tm.awaitsNewShell(SESSION) || !a.tm.hasTerminal(SESSION), { intervals: [1] }).toBe(false)
            if (when === 'after') await commandTyped(a)
            else expect(a.typed()).toEqual([])
            a.mac.agent = a.mac.fresh = a.mac.opencode = null
            a.mac.answer = OtherMac.prototype.answer
            a.mac.release()
            await asked
            expect.soft(a.saved(), 'the saved conversation').toBe(CONVERSATION)
            expect.soft(await a.api(text('PROBE'))).toMatchObject(refused)
            await commandTyped(a)
            await wait(LOOK_MS * 4)
            expect(a.typed()).toEqual([RESUME])

            a.mac.agent = CONVERSATION
            await a.remoteTranscripts.tick()
            expect(await a.api(text('hello'))).toBe('sent')
        })
    }
}

test('T844 another conversation opened in the same shell is saved', async () => {
    const a = app('resume')
    await a.open()
    a.mac.agent = CONVERSATION
    await a.remoteTranscripts.tick()
    a.mac.agent = OTHER
    await a.remoteTranscripts.tick()
    expect(a.saved()).toBe(OTHER)
})

test('T844 a notice for a session whose agent is still starting waits as «starting»', async () => {
    const a = app('resume')
    await a.open()
    const conversations = new ConversationService({
        session: () => ({ cwd: '/w', cliToolName: 'claude' }), hasTerminal: () => true, mirror: { hasExited: () => false }, inputRefusal: a.refusal
    } as unknown as ConversationServiceDeps)
    expect(await conversations.deliverNotice(SESSION, 'notice', 0)).toEqual({ status: 'waiting', reason: 'starting' })
    a.client.onConnection?.(false)
    expect(await conversations.deliverNotice(SESSION, 'notice', 0)).toEqual({ status: 'waiting', reason: 'remote_disconnected' })
})

test('T844 a shell that already ran there, one that is another Mac\'s, and one of this Mac are never refused', async () => {
    for (const kind of ['resume', 'hostOwned', 'local'] as const) {
        const a = app(kind)
        if (kind !== 'local') a.mac.ptys.set(SESSION, { gen: 'kept', pid: 7 })
        await a.open()
        await expect.poll(() => a.tm.hasTerminal(SESSION)).toBe(true)
        expect(await a.api(text('hello')), kind).toBe('sent')
        if (kind !== 'local') await a.reconnect()
        expect(await a.api(text('again')), kind).toBe('sent')
        expect(a.typed(), kind).toEqual(['hello', 'again'])
    }
})

test('T865 the same shell found again still waits for its agent, until the person types', async () => {
    const a = app('codex')
    await a.open()
    await a.viewStarts()
    const mark = a.tm.inputMark(SESSION)
    await a.loseTrack()
    expect.soft(a.tm.inputMark(SESSION), 'what was typed into it still counts').toBe(mark)
    expect.soft(a.state()).toBe('starting')
    expect.soft(await a.api(text('hello'))).toMatchObject(refused)
    a.person('x')
    expect.soft(a.state(), 'the person took the shell').not.toBe('starting')
    expect.soft(await a.api(text('y'))).toBe('sent')
    expect(a.typed()).toEqual(['codex\n', 'x', 'y'])
})

test('T865 a new shell counts from nothing', async () => {
    const a = app('shell')
    await a.open()
    a.person('x')
    expect(a.tm.inputMark(SESSION)).toMatch(/ 1$/)
    await a.lose()
    a.person('\r')
    await expect.poll(() => a.tm.awaitsNewShell(SESSION) || !a.tm.hasTerminal(SESSION), { intervals: [1] }).toBe(false)
    expect(a.tm.inputMark(SESSION)).toMatch(/ 0$/)
})

test('T865 work whose agent is still starting is not closed as done after its shell was found again', async () => {
    const a = app('codex')
    const lead = { id: 'lead', name: 'lead', type: 'regular', cwd: os.tmpdir() }
    a.sessions().splice(0, 1, lead as TerminalSession)
    a.tm.terminals.set('lead', {})
    const viewed: Promise<void>[] = []
    const inside = a.service as unknown as { deps: ControlApiDeps }
    inside.deps.broadcast = (_channel, event) => {
        if ((event as { type?: string }).type === 'opened') viewed.push(a.open().then(a.viewStarts))
    }
    await a.service.openSession({
        workspaceId: 'w', fixedId: SESSION, hostSession: remoteOf.codex, command: 'codex', name: 'work', role: 'work', client: 't865', caller: 'lead'
    } as never)
    await Promise.all(viewed)
    const closing = () => { try { return a.service.closeOwnedWork(SESSION, 'lead') } catch (error) { return error } }
    expect(closing(), 'its command was just typed').toMatchObject({ code: 'unsafe_close' })
    await a.loseTrack()
    expect(closing()).toMatchObject({ code: 'unsafe_close' })
})

for (const [what, kind, over] of [
    ['a command that opens no agent', 'server', () => {}],
    ['an agent that did not show up in time', 'codex', (a) => { a.shell().since -= remoteResume.REMOTE_RESUME_GRACE_MS }],
    ['an agent that was seen', 'codex', (a) => { a.shell().mark = null }],
    ['a shell the person typed into', 'codex', (a) => a.person('x')]
] as [string, Kind, (a: App) => void][]) {
    test(`T865 the state of a session past its wait reads nothing more from the settings: ${what}`, async () => {
        const a = app(kind)
        await a.open()
        await a.viewStarts()
        over(a)
        expect(a.lookupsIn(() => expect(a.state()).not.toBe('starting'))).toBe(0)
    })
}

/** ssh + tmux: this Mac's pty runs the launcher, and the host says whether it starts the command or reattaches. */
const marker = (state: string): string => `\x1b]6973;climanager-remote;${state}\x07`
const BOX = `${'─'.repeat(30)}\r\n❯ \r\n${'─'.repeat(30)}`
async function tmux(kind: 'tmux' | 'tmuxServer' | 'tmuxShell', ...markers: string[]): Promise<App> {
    const a = app(kind)
    await a.open()
    await a.viewStarts()
    a.mac.writes.length = 0
    await a.prints(['connecting', ...markers].map(marker).join(''))
    return a
}
const past = async (look: () => unknown): Promise<void> => {
    const real = Date.now
    Date.now = () => real() + 19_000
    try { await look() } finally { Date.now = real }
}

test('T865 tmux: not connected yet reads starting, connected and dropped too', async () => {
    const a = await tmux('tmuxServer')
    await past(() => expect(a.state()).toBe('starting'))
    await a.prints(marker('waiting:2'))
    await past(() => expect(a.state(), 'ssh never got through').toBe('starting'))
    await a.prints(marker('fresh') + marker('connected'))
    await past(() => expect(a.state()).toBe('idle'))
    await a.prints(marker('waiting:1'))
    await past(() => expect(a.state(), 'dropped').toBe('starting'))
    expect(await a.api(text('hello'))).toMatchObject({ status: 409, code: 'remote_disconnected' })
})

test('T865 tmux: input waits until the agent has drawn its input, and then goes in', async () => {
    const a = await tmux('tmux', 'fresh', 'connected')
    await past(() => expect(a.state()).toBe('starting'))
    expect(await a.api(text('hello'))).toMatchObject(refused)
    await a.prints(BOX)
    expect(await a.api(text('hello'))).toBe('sent')
    await a.prints('\x1b[2J\x1b[H')
    expect(await a.api(text('again')), 'it was there once').toBe('sent')
    expect(a.typed()).toEqual(['hello', 'again'])
})

test('T865 tmux: 20 seconds at most, and the person ends it', async () => {
    const late = await tmux('tmux', 'fresh', 'connected')
    late.shell().since -= remoteResume.REMOTE_RESUME_GRACE_MS
    expect(await late.api(text('hello'))).toBe('sent')
    const taken = await tmux('tmux', 'fresh', 'connected')
    taken.person('x')
    expect(await taken.api(text('y'))).toBe('sent')
})

for (const [what, kind, markers] of [
    ['reattached to a tmux session that already ran', 'tmux', ['connected']],
    ['back after a drop', 'tmux', ['connected', 'waiting:1', 'connected']],
    ['whose command opens no agent', 'tmuxServer', ['fresh', 'connected']],
    ['with no command, where an agent once ran', 'tmuxShell', ['fresh', 'connected']]
] as const) {
    test(`T865 tmux: a session ${what} waits for nothing`, async () => {
        const a = await tmux(kind, ...markers)
        await past(() => expect(a.state()).toBe('idle'))
        expect(await a.api(text('hello'))).toBe('sent')
        expect(a.lookupsIn(() => a.state())).toBe(0)
    })
}

/** This Mac's terminal daemon goes on without the app: what the launcher printed meanwhile is in its answer only. */
const reattached: Record<string, (a: App) => Promise<void>> = {
    'its connection dropped': (a) => a.reconnect(),
    'output was left out': async (a) => { a.client.dispatch({ t: 'gap', id: SESSION, gen: a.tm.terminals.get(SESSION).gen, dropped: 1 }) }
}
for (const [how, reattach] of Object.entries(reattached)) {
    test(`T865 tmux: the connection as the terminal daemon knows it counts after ${how}`, async () => {
        for (const [seen, held, state, sent] of [
            [['connected', 'waiting:1'], 'connected', 'idle', 'sent'],
            [[], 'connected', 'idle', 'sent'],
            [['connected'], 'waiting', 'starting', { code: 'remote_disconnected' }]
        ] as const) {
            const a = await tmux('tmuxServer', ...seen)
            a.mac.remote = { state: held, everConnected: true, at: Date.now(), ...(held === 'waiting' ? { retryIn: 1 } : {}) }
            await reattach(a)
            await past(() => expect.poll(() => a.state(), { intervals: [5], timeout: 1000 }).toBe(state))
            const answer = await a.api(text('hello'))
            if (sent === 'sent') expect(answer).toBe('sent')
            else expect(answer).toMatchObject(sent)
        }
    })
}

test('T865 tmux: a marker that comes while the screen is laid down again is newer than the answer', async () => {
    const a = await tmux('tmuxServer', 'connected')
    a.mac.remote = { state: 'connected', everConnected: true, at: Date.now() }
    let laidDown = false
    a.tm.setHistoryProvider({ prepare: async () => {}, snapshot: async () => null, clear() {}, adopt: async () => {
        await a.prints(marker('waiting:1'))
        laidDown = true
    } })
    await a.reconnect()
    await expect.poll(() => laidDown).toBe(true)
    await wait(LOOK_MS)
    await past(() => expect(a.state()).toBe('starting'))
})

/** What this Mac's terminal daemon keeps of the launcher's markers, by its own lines (the entry starts a daemon when loaded). */
const daemonEntry = readFileSync(path.join(REPO_ROOT, 'src/main/ptyDaemon/ptyDaemonEntry.ts'), 'utf8')
const noteRemoteMarkers = new Function(ts.transpile(
    daemonEntry.slice(daemonEntry.indexOf('function noteRemoteMarkers'), daemonEntry.indexOf('/** A queued item:')), { target: ts.ScriptTarget.ES2022 }
) + '\nreturn noteRemoteMarkers')() as (kept: object, data: string) => void

/** A session the launcher runs in: `reads` is what the pty prints, `keeps` what of it the daemon alone has seen. */
async function launched(up: boolean) {
    const a = await tmux('tmuxServer', 'connected', ...(up ? ['waiting:1', 'connecting'] : []))
    const kept = { remoteScanner: new RemoteStateScanner(), remote: null as OtherMac['remote'] }
    const guard = new ScreenWipeGuard(24)
    const pty = a.tm.terminals.get(SESSION)
    const send = (m: object) => a.client.dispatch({ id: SESSION, gen: pty.gen, ...m })
    const keeps = (data: string): string => {
        noteRemoteMarkers(kept, data)
        a.mac.remote = kept.remote
        return guard.push(data)
    }
    const reads = (data: string): void => { const passed = keeps(data); if (passed) send({ t: 'output', data: passed }) }
    keeps(marker('connected') + (up ? marker('waiting:1') + marker('connecting') : ''))
    const settled = () => expect.poll(() => pty.reattaching, { intervals: [5] }).toBe(false)
    return { a, send, keeps, reads, settled, reattach: { socket: a.reconnect, gap: async () => send({ t: 'gap', dropped: 85_000 }) } }
}

for (const up of [true, false]) for (const how of ['socket', 'gap'] as const) for (const cut of [0, 4, 12, 24, -1, 99]) {
    test(`T865 tmux: the ${up ? '«connected»' : '«waiting»'} marker cut at ${cut} by a reattach (${how}) is read`, async () => {
        const { a, keeps, reads, send, settled, reattach } = await launched(up)
        const whole = marker(up ? 'connected' : 'waiting:30')
        if (how === 'socket') {
            reads(whole.slice(0, cut))
            await reattach.socket()
        } else {
            const passed = keeps(whole.slice(0, cut))
            // the tail follows the notice at once, before the reattach is answered
            void reattach.gap()
            if (passed) send({ t: 'output', data: passed })
        }
        await settled()
        reads(whole.slice(cut) + (up ? 'ready\r\n$ ' : '\r\nConnection lost.\r\n'))
        const answer = await a.api(text('hello'))
        if (up) expect(answer).toBe('sent')
        else expect(answer).toMatchObject({ code: 'remote_disconnected' })
        expect(a.typed()).toEqual(up ? ['hello'] : [])
    })
}

for (const how of ['socket', 'gap'] as const) {
    test(`T865 tmux: the start of a marker whose end went by unseen (${how}) joins nothing that comes later`, async () => {
        const { a, keeps, reads, settled, reattach } = await launched(false)
        reads(marker('waiting:1').slice(0, -1))
        await wait(5)
        keeps('\x07' + marker('connecting') + marker('connected'))
        await reattach[how]()
        await settled()
        reads('\x07$ ')
        expect(await a.api(text('hello'))).toBe('sent')
    })
}

test('T865 tmux: a marker left out before the start of the next one does not lose that next one', async () => {
    const { a, keeps, reads, send, settled, reattach } = await launched(true)
    keeps(marker('waiting:2'))
    await wait(5)
    const passed = keeps(marker('connected').slice(0, 12))
    void reattach.gap()
    send({ t: 'output', data: passed })
    await settled()
    reads(marker('connected').slice(12))
    expect(await a.api(text('hello'))).toBe('sent')
})

test('T865 tmux: just connected again, before the host has drawn its screen, is not at rest', async () => {
    const a = await tmux('tmuxServer', 'connected', 'waiting:1')
    const real = Date.now
    const at = (ms: number) => { Date.now = () => real() + ms }
    try {
        at(19_000)
        await a.prints(marker('connected'))
        expect(a.state()).toBe('busy')
        at(21_000)
        expect(a.state()).toBe('idle')
    } finally { Date.now = real }
})

test('T865 tmux: a rule in a login banner is not the agent\'s input box', async () => {
    const a = await tmux('tmux', 'fresh', 'connected')
    await a.prints(`Welcome\r\n${'─'.repeat(30)}\r\n`)
    await past(() => expect(a.state()).toBe('starting'))
    expect(await a.api(text('hello'))).toMatchObject(refused)
})

test('T865 the state of a session that waits for its agent reads nothing more from the settings', async () => {
    const here = await tmux('tmux', 'fresh', 'connected')
    const there = app('codex')
    await there.open()
    await there.viewStarts()
    for (const a of [here, there]) expect(a.lookupsIn(() => expect(a.state()).toBe('starting'))).toBe(0)
})
