import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import Module from 'module'
import net from 'net'
import os from 'os'
import path from 'path'
import { Terminal } from '@xterm/headless'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { OpenEscape } from '../../src/main/ptyDaemon/handoff'
import { PtyDaemonClient, ptyDaemonPaths, type PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { ApprovalAlerts } from '../../src/main/ApprovalAlerts'
import { startupPromptAnswer, watchStartupPrompts } from '../../src/renderer/src/utils/startupPrompts'
import { daemonBehind } from '../../src/renderer/src/utils/daemonVersion'
import { REPO_ROOT } from './helpers'

/**
 * T996 — the app around a daemon that changes its code (decision 0023 stage 2), with no daemon and no exec: a stand-in on
 * the real socket says what a daemon says, and holds the moment between the two for as long as a test needs.
 */

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
type Handler = (event: unknown, ...args: unknown[]) => unknown
/** What the window asks the last manager made. */
const handlers = new Map<string, Handler>()
const MANAGER = require.resolve('../../src/main/TerminalManager')
const loadedBefore = require.cache[MANAGER]
delete require.cache[MANAGER]
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: (channel: string, listener: Handler) => void handlers.set(channel, listener), on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
moduleWithLoad._load = realLoad
if (loadedBefore) require.cache[MANAGER] = loadedBefore
else delete require.cache[MANAGER]

const COLS = 80
const ROWS = 24
const RULE = '─'.repeat(COLS - 3)
const BUSY = ['✳ Galloping… (8s · ↓ 527 tokens)', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\r\n')
const RESTING = ['✻ Cogitated for 11s', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\r\n')
const ASKING = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel · Tab to amend'].join('\r\n')

const cleanups: Array<() => void> = []
test.afterEach(() => {
    for (const clean of cleanups.splice(0).reverse()) clean()
})

function folder(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h-'))
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

/** Holds one terminal, `sh`. Told to change its code it drops the connection and answers nothing until `release`. */
class StandIn {
    readonly paths: PtyDaemonPaths
    readonly heard: any[] = []
    version = '1.0.0'
    screen = ''
    holdHello = false
    holdAttach = false
    holdSpawn = false
    private waiting: Array<() => void> = []
    private readonly server: net.Server
    private readonly sockets = new Set<net.Socket>()

    constructor(readonly features: string[] = ['mouse-encoding', 'handoff']) {
        this.paths = ptyDaemonPaths(folder())
        fs.mkdirSync(this.paths.dir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(path.dirname(this.paths.socket), { recursive: true, mode: 0o700 })
        this.server = net.createServer((socket) => {
            this.sockets.add(socket)
            socket.on('error', () => undefined)
            let buffer = ''
            socket.on('data', (chunk) => {
                buffer += chunk
                const lines = buffer.split('\n')
                buffer = lines.pop()!
                for (const line of lines) this.answer(socket, JSON.parse(line))
            })
        })
        cleanups.push(() => this.stop())
    }

    stop(): void {
        for (const socket of this.sockets) socket.destroy()
        this.server.close()
    }

    listen(): Promise<void> {
        return new Promise((resolve) => this.server.listen(this.paths.socket, resolve))
    }

    private later(hold: boolean, work: () => void): void {
        if (hold) this.waiting.push(work)
        else work()
    }

    release(): void {
        for (const work of this.waiting.splice(0)) work()
    }

    private answer(socket: net.Socket, m: any): void {
        const say = (o: object): void => void socket.write(JSON.stringify(o) + '\n')
        const ok = (more: object = {}): void => say({ t: 'reply', rid: m.rid, ok: true, ...more })
        if (m.t !== 'hello') this.heard.push(m)
        if (m.t === 'hello') this.later(this.holdHello, () => say({ t: 'hello', ok: true, protocol: 3, pid: process.pid, generation: 'g', appVersion: this.version, features: this.features }))
        if (m.t === 'list') ok({ terminals: [{ id: 'sh', gen: 'one', pid: process.pid, cols: COLS, rows: ROWS, exited: null }] })
        if (m.t === 'attach') this.later(this.holdAttach, () => ok({ attach: { gen: 'one', pid: process.pid, snapshot: this.screen, cols: COLS, rows: ROWS, exited: null, title: null } }))
        if (m.t === 'spawn') this.later(this.holdSpawn, () => ok({ pid: process.pid }))
        if (m.t === 'handoff-check') ok()
        if (m.t === 'handoff') {
            this.holdHello = this.holdAttach = true
            this.version = '2.0.0'
            socket.destroy()
        }
    }

    typed(): string[] {
        return this.heard.filter((m) => m.t === 'input').map((m) => m.data)
    }

    asked(kind: string): number {
        return this.heard.filter((m) => m.t === kind).length
    }
}

function client(daemon: StandIn, more: object = {}): PtyDaemonClient {
    const made = new PtyDaemonClient(daemon.paths, { execPath: process.execPath, entry: 'playwright', appVersion: '2.0.0', handsOver: true, ...more })
    cleanups.push(() => made.disconnect())
    return made
}

async function appOn(daemon: StandIn) {
    const app = client(daemon)
    const terminals = new TerminalManager()
    const mirror = new TerminalMirror(terminals)
    terminals.setHistoryProvider({
        prepare: async () => undefined,
        snapshot: async () => null,
        clear: () => undefined,
        adopt: (id, s) => mirror.adopt(id, { cols: s.cols, rows: s.rows }, s.data, s.title ?? null)
    })
    terminals.setPtyDaemon(app, { spawnNew: true })
    await (terminals as any).attachView('sh', os.tmpdir(), COLS, ROWS)
    return { app, terminals, mirror }
}

test('while the daemon changes its code a person\'s keys wait for it, and nothing typed for them does', async () => {
    const daemon = new StandIn()
    daemon.screen = BUSY
    await daemon.listen()
    const { app, terminals, mirror } = await appOn(daemon)
    expect(terminals.writeInput('sh', 'before', 'control')).toBe(true)
    await expect.poll(() => app.keepsInput).toBe(true)

    const refusedAll = (): void => {
        expect(terminals.writeInput('sh', 'yes, go on', 'control'), 'the Control API').toBe(false)
        expect(terminals.writeInput('sh', '\r', 'control'), 'its Enter').toBe(false)
        expect(terminals.writeInput('sh', '\x1b'), 'Chat').toBe(false)
        expect(terminals.writeToTerminal('sh', 'claude\r'), 'a loop').toBe(false)
        expect(handlers.get('terminal-startup-answer')!({}, 'sh', '\r'), 'an answer to a startup question').toBe(false)
    }
    refusedAll()
    expect(terminals.writeInput('sh', 'k', 'keys' as never)).toBe(true)
    expect(terminals.writeInput('sh', 'claude --resume x\n', 'startup')).toBe(true)

    // Back, and a question came up meanwhile: this app still shows the screen from before.
    daemon.screen = ASKING
    daemon.holdHello = false
    daemon.release()
    await expect.poll(() => daemon.typed()).toEqual(['before', 'k', 'claude --resume x\n'])
    await expect.poll(() => daemon.asked('attach')).toBe(2)
    expect(app.keepsInput).toBe(false)
    expect(mirror.showsAwaitingInput('sh')).toBe(false)
    refusedAll()

    daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => mirror.showsAwaitingInput('sh')).toBe(true)
    await expect.poll(() => terminals.writeInput('sh', '2', 'control')).toBe(true)
    await expect.poll(() => daemon.typed()).toEqual(['before', 'k', 'claude --resume x\n', '2'])
})

test('a daemon that is gone after all does not leave its terminals «changing»', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    expect(terminals.hostChanging('sh')).toBe(true)
    daemon.stop()
    await expect.poll(() => terminals.hostChanging('sh'), { timeout: 15_000 }).toBe(false)
})

/** Taken with «yes» while its terminal starts, so nobody would hear a «no» when it is typed at last. */
const START_INPUT = [['one', 'direct'], ['two', 'keys'], ['three\r', 'startup']] as const

test('a terminal asked for while the daemon changes its code gets what was typed for it, all of it', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    const started = (terminals as any).attachView('new', os.tmpdir(), COLS, ROWS)
    await expect.poll(() => (terminals as any).daemonStartInput.has('new')).toBe(true)
    for (const [data, source] of START_INPUT) expect(terminals.writeInput('new', data, source)).toBe(true)
    expect(daemon.asked('spawn')).toBe(0)
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await started
    await expect.poll(() => daemon.typed()).toEqual(START_INPUT.map(([data]) => data))
})

test('the daemon is not told to go while a terminal is starting, nor before that terminal has its input', async () => {
    const daemon = new StandIn()
    daemon.holdSpawn = true
    await daemon.listen()
    const { terminals } = await appOn(daemon)
    const started = (terminals as any).attachView('new', os.tmpdir(), COLS, ROWS)
    await expect.poll(() => daemon.asked('spawn')).toBe(1)
    await expect.poll(() => daemon.asked('handoff-check')).toBe(1)
    for (const [data, source] of START_INPUT) expect(terminals.writeInput('new', data, source)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(daemon.asked('handoff'), 'three times the rest it waits for').toBe(0)
    daemon.release()
    await started
    await expect.poll(() => daemon.asked('handoff')).toBe(1)
    const order = daemon.heard.filter((m) => m.t === 'input' || m.t === 'handoff').map((m) => m.data ?? m.t)
    expect(order).toEqual([...START_INPUT.map(([data]) => data), 'handoff'])
})

/** One terminal whose daemon changes its code once `changesAfter` writes went in. */
function api(changesAfter: number) {
    const writes: string[] = []
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const changing = (): boolean => writes.length >= changesAfter
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
            foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10', hostChanging: changing,
            writeInput: (_id: string, value: string) => !changing() && writes.push(value) > 0
        },
        mirror: new Proxy({
            attach() {}, flush: async () => {}, lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }),
            inputBox: () => ({ typed: writes.at(-1) === '\r' ? '' : writes.join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
    return { service, writes }
}

test('whoever asked for the input is told: refused before the text, or before its Enter', async () => {
    const before = api(0)
    await expect(before.service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ status: 409, code: 'host_updating', details: { written: false } })
    await expect(before.service.sendInput('s', { keys: ['enter'] })).rejects.toMatchObject({ code: 'host_updating' })
    expect(await before.service.typeIntoLoop('s', 'go on', 'claude')).toBe('updating')
    expect(before.writes).toEqual([])

    const between = api(1)
    await expect(between.service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ code: 'host_updating', details: { written: true } })
    expect(between.writes).toEqual(['go on'])
    expect(await api(1).service.typeIntoLoop('s', 'go on', 'claude'), 'it is in the box, unsent').toBe('stuck')
})

test('a Chat message that waited its turn waits on, unless its text already went in', async () => {
    for (const written of [false, true]) {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
        events.emit('created', 's', COLS, ROWS)
        const show = async (screen: string): Promise<void> => {
            events.emit('output', 's', `\x1b[2J\x1b[H${screen}`)
            await mirror.flush('s')
        }
        await show(BUSY)
        let changing = true
        let refused = 0
        const typed: string[] = []
        const service = new ConversationService({
            session: () => ({ cwd: '/w', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: async (_id, text) => {
                if (changing) refused++
                if (changing) throw Object.assign(new Error('changing'), { code: 'host_updating', details: { written } })
                return typed.push(text) > 0
            },
            agentProcess: async () => '42',
            agentAgeSeconds: async () => 60,
            onChange: () => undefined
        })
        service.subscribe('s')
        expect(await service.send('s', 'next step')).toEqual({ status: 'queued' })
        await show(RESTING)
        const poll = (): Promise<void> => (service as unknown as { pollRound(): Promise<void> }).pollRound()
        await expect.poll(async () => (await poll(), refused), { timeout: 8_000 }).toBeGreaterThan(0)
        const now = await service.getConversation('s')
        expect([now.queued?.length ?? 0, now.unsent?.length ?? 0]).toEqual(written ? [0, 1] : [1, 0])
        changing = false
        if (!written) await expect.poll(async () => (await poll(), typed), { timeout: 8_000 }).toEqual(['next step'])
        else expect(typed).toEqual([])
    }
})

/** One session on a real mirror, read by the sidebar's poller. */
async function watched(screen: string) {
    let now = 1_000_000
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never, () => now)
    const reader = Object.assign(Object.create(mirror) as TerminalMirror, { ids: () => ['s'] })
    const poller = new SessionScreenStatusPoller({ mirror: reader, hookStatus: () => null, publish: () => undefined, now: () => now } as never)
    events.emit('created', 's', COLS, ROWS)
    events.emit('output', 's', screen)
    await mirror.flush('s')
    return { mirror, reader, poller, now: () => now, pass: (ms: number) => void (now += ms), again: (history: string) => mirror.adopt('s', { cols: COLS, rows: ROWS }, history) }
}

test('a turn that ends, or a question that comes up, while the daemon is away is seen on the new screen', async () => {
    for (const [after, expected] of [[RESTING, { state: 'idle' }], [ASKING, { state: 'waiting', question: 'Do you want to proceed?' }]] as const) {
        const s = await watched(BUSY)
        expect(s.poller.tick()).toMatchObject([{ sessionId: 's', state: 'working' }])
        const seen = s.mirror.outputCount('s')
        s.pass(60_000)
        await s.again(after)
        const back = s.now()
        s.pass(60_000)
        expect(s.poller.tick()).toMatchObject([{ sessionId: 's', ...expected }])
        expect(s.mirror.outputCount('s')).toBeGreaterThan(seen)
        expect(s.mirror.lastOutputAt('s')).toBe(back)
    }
})

test('a session at rest printed when it did, however often it is attached to again', async () => {
    const s = await watched(RESTING)
    const printed = s.now()
    s.poller.tick()
    const DAY = 24 * 60 * 60_000
    for (let i = 0; i < 3; i++) {
        s.pass(DAY)
        const seen = s.mirror.outputCount('s')
        await s.again(`${'an older line\r\n'.repeat(3 * ROWS)}\x1b[2J\x1b[H${RESTING}`)
        expect(s.mirror.lastOutputAt('s')).toBe(printed)
        expect(s.mirror.outputCount('s'), 'readers look again all the same').toBeGreaterThan(seen)
        expect(s.poller.tick()).toEqual([])
    }
})

test('a look while the screen is being laid down again sees the one before it, not half of one', async () => {
    const working = await watched(BUSY)
    working.poller.tick()
    working.pass(60_000)
    const laid = working.again(BUSY)
    expect(working.poller.tick(), 'still working, nothing «finished»').toEqual([])
    const again = working.again(RESTING)
    expect(working.poller.tick()).toEqual([])
    await Promise.all([laid, again])
    working.pass(1_000)
    expect(working.poller.tick()).toMatchObject([{ sessionId: 's', state: 'idle' }])

    const approval = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.357-timed-rm-110.txt'), 'utf8').split('\n').join('\r\n')
    const asking = await watched(approval)
    const shown: string[] = []
    const alerts = new ApprovalAlerts({
        mirror: asking.reader, sessionName: () => 'S', hookWaits: () => false, isSeen: () => false, isSilentHere: () => false, enabled: () => true,
        show: () => (shown.push('shown'), { close: () => void shown.push('taken back') }), phone: () => undefined, now: asking.now
    } as never) as unknown as { tick(): void }
    alerts.tick()
    expect(shown).toEqual(['shown'])
    asking.pass(1_000)
    const back = asking.again(approval)
    alerts.tick()
    await back
    asking.pass(1_000)
    alerts.tick()
    expect(shown).toEqual(['shown'])
})

test('an answer to a startup question stops at the first key the terminal did not take: its Enter alone would pick «No, exit»', async () => {
    const rows = ['Do you trust the files in this folder?', '', '  1. Yes, I trust this folder', '❯ 2. No, exit', '', 'Enter to confirm · Esc to cancel']
    const answer = startupPromptAnswer(rows)!
    expect(answer).toEqual(['\x1b[A', '\r'])
    const pressed: string[] = []
    let changing = true
    let parsed = (): void => undefined
    const stop = watchStartupPrompts(
        {
            rows: rows.length,
            buffer: { active: { viewportY: 0, getLine: (row) => ({ translateToString: () => rows[row] }) } },
            onWriteParsed: (listener) => ((parsed = listener), { dispose: () => undefined })
        },
        async (key) => {
            pressed.push(key)
            return !changing || ((changing = false), false)
        }
    )
    cleanups.push(stop)
    parsed()
    await expect.poll(() => pressed.length, { timeout: 8_000 }).toBe(3)
    expect(pressed, 'refused, then the whole answer again').toEqual([answer[0], ...answer])
})

test('a terminal taken over as the app starts has printed nothing yet', async () => {
    const mirror = new TerminalMirror({ events: new EventEmitter(), getSize: () => null, hasTerminal: () => false } as never)
    await mirror.adopt('s', { cols: COLS, rows: ROWS }, RESTING)
    expect([mirror.lastOutputAt('s'), mirror.outputCount('s')]).toEqual([0, 0])
})

test('a string a program never closes is not kept without end, and what follows still goes nowhere', async () => {
    const write = (terminal: Terminal, data: string): Promise<void> => new Promise((resolve) => terminal.write(data, resolve))
    const text = (terminal: Terminal): string => terminal.buffer.active.getLine(0)!.translateToString(true)
    const LINE = 'plain text without an escape '.repeat(1_000)
    for (const opener of ['\x1bP', '\x1b_', '\x1b]', '\x1bX', '\x90', '\x98']) {
        const terminal = new Terminal({ allowProposedApi: true, cols: 40 })
        const open = new OpenEscape()
        let most = 0
        for (const data of [`a${opener}`, ...Array<string>(40).fill(LINE)]) {
            await write(terminal, data)
            open.parsed(terminal, data)
            most = Math.max(most, open.text.length)
        }
        expect(most, JSON.stringify(opener)).toBeLessThanOrEqual(64 * 1024)
        expect(open.text.startsWith(opener)).toBe(true)

        const other = new Terminal({ allowProposedApi: true, cols: 40 })
        await write(other, `a${open.text}`)
        for (const each of [terminal, other]) {
            await write(each, `${LINE}\x1b\\b`)
            expect(text(each), JSON.stringify(opener)).toBe('ab')
            each.dispose()
        }
    }
})

test('Settings says what the daemon really does: one that cannot change is not said to try again', async () => {
    const cases = [
        [['mouse-encoding'], {}, 'too_old'],
        [['mouse-encoding', 'handoff'], { handoffAllowed: () => false }, 'off'],
        [['mouse-encoding', 'handoff'], { handsOver: false }, 'not_asked'],
        [['mouse-encoding', 'handoff'], {}, null]
    ] as const
    for (const [features, launch, stays] of cases) {
        const daemon = new StandIn([...features])
        await daemon.listen()
        const app = client(daemon, launch)
        const startedAtMs = Date.now() - process.uptime() * 1000
        fs.writeFileSync(path.join(daemon.paths.dir, 'daemon.pid'), `${process.pid}\ng\n`)
        fs.writeFileSync(path.join(daemon.paths.dir, 'daemon.identity'), JSON.stringify({ pid: process.pid, protocol: 3, startedAtMs, appVersion: '1.0.0' }))
        await app.list()
        const running = app.running()!
        expect(running).toMatchObject({ version: '1.0.0', stays })
        const said = daemonBehind(running, '2.0.0')!
        expect(said.includes('tries again'), String(stays)).toBe(stays === null)
        expect(said.includes('until every session in it has ended'), String(stays)).toBe(stays !== null)
        expect(daemonBehind({ ...running, version: '2.0.0' }, '2.0.0')).toBeNull()
    }
})

test('switched off in Settings the daemon is never asked, and switched off during its check it is not told to go', async () => {
    const off = new StandIn()
    const during = new StandIn()
    await Promise.all([off.listen(), during.listen()])
    await client(off, { handoffAllowed: () => false }).list()
    const app = client(during, { handoffAllowed: () => during.asked('handoff-check') === 0 })
    await app.list()
    await expect.poll(() => app.handoffProblem).toContain('switched off')
    expect([off.asked('handoff-check'), off.asked('handoff'), during.asked('handoff-check'), during.asked('handoff')]).toEqual([0, 0, 1, 0])

    const main = fs.readFileSync(path.join(REPO_ROOT, 'src/main/index.ts'), 'utf8')
    expect(main).toContain("handoffAllowed: () => (store.get('settings') as UserSettings | undefined)?.updateTerminalHostInPlace !== false")
})
