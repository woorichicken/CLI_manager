import { expect, test } from '@playwright/test'
import { readFileSync } from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import ts from 'typescript'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as remoteResume from '../../src/main/remoteResume'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { REPO_ROOT } from './helpers'

/**
 * T840 — input for the agent while this app starts a session's shell again on another Mac: until the agent is seen there,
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
    lines('const remoteStarts =', '/** The conversation found on the host is stored'),
    lines('const remoteRefusal =', 'const sessionById ='),
    lines('terminalManager.onRemoteConnection =', "// This Mac's own daemon"),
    lines("terminalManager.events.on('output', (id: string, data: string) => remoteSessions", '// A remote terminal the daemon kept'),
    lines("ipcMain.handle('get-remote-launch-command'", '    ipcMain.handle('),
    'return { remoteTranscripts, remoteRefusal }'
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
    looks = 0
    unheard = false
    daemon = 'daemon-1'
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
                this.ptys.set(m.id, { gen: m.gen, pid: 100 + ++this.made })
                return { ok: true, pid: this.ptys.get(m.id)!.pid }
            }
            const held = this.ptys.get(m.id)
            return held ? { ok: true, attach: { id: m.id, ...held, cols: 80, rows: 24, snapshot: '' } } : { ok: false, error: 'unknown_terminal' }
        }
        client.send = (m: any) => {
            if (m.t === 'input' && this.ptys.get(m.id)?.gen === m.gen) {
                this.writes.push({ gen: m.gen, data: m.data })
                if (m.data.startsWith('claude')) this.front = this.afterCommand
            }
            return true
        }
        return client
    }

    /** What `RemoteTranscripts` gets for the script it runs there. */
    ssh(script: string): Buffer | null {
        const front = /__CLIM_FRONT_\w+__/.exec(script)?.[0]
        if (front) {
            this.looks++
            return this.front === 'silent' ? null : Buffer.from(`${front} ${this.front}\n`)
        }
        const sync = /__CLIM_SYNC_\w+__/.exec(script)![0]
        return Buffer.from(`${sync}\n@@ ${SESSION} ${this.agent ? `claude ${this.agent}` : '- -'} 0 0 0 -\n`)
    }
}

type Kind = 'resume' | 'own' | 'shell' | 'hostOwned' | 'local'

const remoteOf: Record<Kind, TerminalSession['remote']> = {
    resume: { host: 'mini', via: 'daemon', command: 'claude', conversation: { agent: 'claude', id: CONVERSATION } },
    own: { host: 'mini', via: 'daemon', command: 'claude --model haiku' },
    shell: { host: 'mini', via: 'daemon' },
    hostOwned: { host: 'mini', via: 'daemon', command: 'claude', hostOwned: true } as TerminalSession['remote'],
    local: undefined
}

function app(kind: Kind) {
    const mac = new OtherMac()
    const tm = new TerminalManager() as any
    const mirror = new TerminalMirror(tm)
    const client = mac.client()
    tm.setHistoryProvider({ prepare: async () => {}, snapshot: async () => null, clear() {}, adopt: async () => {} })
    if (kind === 'local') tm.setPtyDaemon(client, { spawnNew: true })
    else tm.setRemoteDaemons({ client: () => client, route: () => ({ target: 'mini', meta: { name: 'work', from: 'this Mac' }, ...(kind === 'hostOwned' ? { attachOnly: true } : {}) }) })
    const remote = remoteOf[kind]
    const data: Record<string, any> = {
        workspaces: [{ id: 'w', name: 'w', path: os.tmpdir(), sessions: [{ id: SESSION, name: 'work', type: 'regular', cwd: os.tmpdir(), ...(remote ? { remote } : {}) }] }]
    }
    const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
    const sessionById = (id: string): TerminalSession | undefined => (data.workspaces as Workspace[])[0].sessions.find((s) => s.id === id)
    class Transcripts extends RemoteTranscripts {}
    Object.assign(Transcripts.prototype, { run: async (_host: string, script: string) => mac.ssh(script) })
    const handlers: Record<string, (event: unknown, id: string) => Promise<string | undefined>> = {}
    const remoteSessions = new RemoteSessions()
    const scope: Record<string, unknown> = {
        ...remoteResume,
        terminalManager: tm, terminalMirror: mirror, remoteSessions, store, sessionById, statSync: () => ({ size: 1 }), path, os, process,
        RemoteTranscripts: Transcripts, app: { getPath: () => path.join(os.tmpdir(), 't840-none') },
        persistRemoteConversation: () => {}, cliSessionTracker: new CLISessionTracker(), hostCatalog: { inputRefusal: () => null },
        ipcMain: { handle: (name: string, handler: (event: unknown, id: string) => Promise<string | undefined>) => { handlers[name] = handler } },
        setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / FASTER)
    }
    const { remoteTranscripts, remoteRefusal } = new Function(...Object.keys(scope), wiring)(...Object.values(scope)) as {
        remoteTranscripts: RemoteTranscripts
        remoteRefusal: (id: string) => string | null
    }
    const service = new ControlApiService({
        store, terminals: tm, mirror, hookStatus: () => null, relations: { forget() {}, recordOpened() {} }, broadcast() {}, remoteInputRefusal: remoteRefusal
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
        mac, tm, client, remoteTranscripts,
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
            client.onConnection?.(false)
            await client.recover(lost, mac.daemon)
            client.onConnection?.(true)
        },
        person: (data: string) => tm.writeInput(SESSION, data, 'direct'),
        api: (input: Record<string, unknown>) => service.sendInput(SESSION, input as never).then(() => 'sent', (error) => error),
        typed: () => mac.writes.map((w) => w.data),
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
const command = (kind: Kind): string => (kind === 'own' ? 'claude --model haiku\n' : RESUME)
const commandTyped = (a: App, kind: Kind = 'resume') => expect.poll(() => a.typed(), { intervals: [5], timeout: 3000 }).toContain(command(kind))

for (const way of ways) {
    for (const kind of ['resume', 'own'] as const) {
        test(`T840 ${way.name} (${kind}): nothing for the agent reaches the shell before it is seen, and its command goes in`, async () => {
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
        test(`T840 ${way.name}: ${mode === 'attach' ? 'a Loop job' : 'a bot job'} is refused too, by its minute and by hand`, async () => {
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

    test(`T840 ${way.name}: a program in front that is not the agent, and an answer about the shell before, end nothing`, async () => {
        const a = app('resume')
        await way.start(a)
        await commandTyped(a)
        await a.remoteTranscripts.tick()
        await wait(LOOK_MS * 4)
        expect(a.mac.front).toBe('busy')
        expect(await a.api(text('hello'))).toMatchObject(refused)

        const late = a.remoteTranscripts as unknown as { deps: { sessions: () => { pid?: number }[] } }
        const { sessions } = late.deps
        late.deps.sessions = () => sessions().map((s) => ({ ...s, pid: 1 }))
        a.mac.agent = CONVERSATION
        await a.remoteTranscripts.tick()
        expect(await a.api(text('hello'))).toMatchObject(refused)
        expect(a.typed()).toEqual([RESUME])
    })

    test(`T840 ${way.name}: a command that ended leaves a shell, and input goes there again`, async () => {
        const a = app('resume')
        a.mac.afterCommand = 'shell'
        await way.start(a)
        await commandTyped(a)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await expect.poll(() => a.api(text('later')), { intervals: [LOOK_MS] }).toBe('sent')
        expect(a.typed()).toEqual([RESUME, 'later'])
    })

    test(`T840 ${way.name}: a program the profile opened is waited for, then nothing is typed and input goes in`, async () => {
        const a = app('resume')
        a.mac.front = 'busy'
        await way.start(a)
        await expect.poll(() => a.mac.looks, { intervals: [5] }).toBeGreaterThan(2)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await expect.poll(() => a.api(text('later')), { intervals: [LOOK_MS] }).toBe('sent')
        await wait(LOOK_MS * 3)
        expect(a.typed()).toEqual(['later'])
    })

    test(`T840 ${way.name}: the shell ending ends it`, async () => {
        const a = app('resume')
        await way.start(a)
        expect(await a.api(text('hello'))).toMatchObject(refused)
        a.tm.events.emit('exited', SESSION, { by: 'program', exitCode: 0 })
        expect(await a.api(text('hello'))).toMatchObject({ status: 409, code: 'exited' })
        expect((a.tm.inputMark(SESSION) as string).endsWith(' 0'), 'the same pty, nothing typed').toBe(true)
    })

    test(`T840 ${way.name}: 20 seconds at most, also when the other Mac answers nothing`, async () => {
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
        test(`T840 ${way.name} (${kind}): the person's first key goes in, and the command is not typed behind it`, async () => {
            const a = app(kind)
            await way.start(a)
            a.person('l')
            await wait(LOOK_MS * 6)
            expect(a.typed()).toEqual(['l'])
            expect(await a.api(text('s'))).toBe('sent')
        })
    }

    test(`T840 ${way.name}: the person types after the command: input is no longer refused`, async () => {
        const a = app('resume')
        await way.start(a)
        await commandTyped(a)
        a.person('y')
        expect(await a.api(text('es'))).toBe('sent')
        expect(a.typed()).toEqual([RESUME, 'y', 'es'])
    })

    test(`T840 ${way.name}: the connection drops and comes back to the same shell: still refused, and the command goes in once`, async () => {
        const a = app('resume')
        await way.start(a)
        await a.reconnect()
        expect(await a.api(text('hello'))).toMatchObject(refused)
        await commandTyped(a)
        await wait(LOOK_MS * 4)
        expect(a.typed()).toEqual([RESUME])
    })

    test(`T840 ${way.name}: a session with no command is never refused`, async () => {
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

test('T840 a shell that already ran there, one that is another Mac\'s, and one of this Mac are never refused', async () => {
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
