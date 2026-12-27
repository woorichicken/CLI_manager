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
import { keysTooLate, type HostBehind } from '../../src/main/ptyDaemon/hostChanging'
import { PtyDaemonClient, ptyDaemonPaths, type PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { ApprovalAlerts } from '../../src/main/ApprovalAlerts'
import { handleTerminalSocket } from '../../src/main/phone/phoneSockets'
import type { PhoneTerminalServerMessage } from '../../src/shared/phone'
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

const MORE_THAN_XTERM_KEEPS_WAITING = 51_000_000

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
    turnsAway = false
    generation = 'g'
    cols = COLS
    rows = ROWS
    ended = false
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

    say(message: object): void {
        for (const socket of this.sockets) socket.write(JSON.stringify(message) + '\n')
    }

    drop(): void {
        for (const socket of this.sockets) socket.destroy()
        this.sockets.clear()
    }

    release(): void {
        for (const work of this.waiting.splice(0)) work()
    }

    private answer(socket: net.Socket, m: any): void {
        const say = (o: object): void => void socket.write(JSON.stringify(o) + '\n')
        const ok = (more: object = {}): void => say({ t: 'reply', rid: m.rid, ok: true, ...more })
        if (m.t === 'hello' && this.turnsAway) return void socket.destroy()
        if (m.t !== 'hello') this.heard.push(m)
        if (m.t === 'hello') this.later(this.holdHello, () => say({ t: 'hello', ok: true, protocol: 3, pid: process.pid, generation: this.generation, appVersion: this.version, features: this.features }))
        if (m.t === 'list') ok({ terminals: [{ id: 'sh', gen: 'one', pid: process.pid, cols: this.cols, rows: this.rows, exited: null }] })
        if (m.t === 'attach') {
            this.later(this.holdAttach, () =>
                this.ended
                    ? say({ t: 'reply', rid: m.rid, ok: false, error: 'unknown_terminal' })
                    : ok({ attach: { gen: 'one', pid: process.pid, snapshot: this.screen, cols: this.cols, rows: this.rows, exited: null, title: null } })
            )
        }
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

async function appOn(daemon: StandIn, launch: object = {}) {
    const app = client(daemon, launch)
    const terminals = new TerminalManager()
    const mirror = new TerminalMirror(terminals)
    terminals.setHistoryProvider({
        prepare: async () => undefined,
        snapshot: async () => null,
        clear: () => undefined,
        adopt: (id, s) => mirror.adopt(id, { cols: s.cols, rows: s.rows }, s.data, s.title ?? null)
    })
    terminals.setPtyDaemon(app, { spawnNew: true })
    await (terminals as any).attachView('sh', os.tmpdir(), daemon.cols, daemon.rows)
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

test('when a person last typed: a key kept through the change counts from its press, and only for who began before it', async () => {
    const daemon = new StandIn()
    daemon.screen = RESTING
    await daemon.listen()
    const { app, terminals, mirror } = await appOn(daemon)
    const times = (at: number) => [terminals.personTypedSince('sh', at), terminals.noticeInterruptedSince('sh', at)]
    const start = performance.now()
    expect(terminals.writeInput('sh', 'before', 'control')).toBe(true)
    await expect.poll(() => app.keepsInput).toBe(true)
    expect(terminals.writeInput('sh', 'words that are refused')).toBe(false)
    expect(times(start), 'what did not go in is nobody\'s typing').toEqual([false, false])
    expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)
    expect(times(start)).toEqual([true, true])

    const afterTheKey = performance.now() + 0.001
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => daemon.typed()).toEqual(['before', 'k'])
    await expect.poll(() => terminals.behind('sh')).toBeNull()
    await mirror.flush('sh')
    expect(times(start), 'one that began before the key is still stopped by it').toEqual([true, true])
    expect(times(afterTheKey), 'one that began after it is not').toEqual([false, false])
})

function phoneOn(terminals: unknown) {
    const replies: PhoneTerminalServerMessage[] = []
    const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (raw: string) => replies.push(JSON.parse(raw)) })
    cleanups.push(() => socket.emit('close'))
    handleTerminalSocket(socket as never, 'sh', 'drive', { terminals: terminals as never, recordPhoneInput() {}, subscribeConversation: () => () => undefined, sessionExists: () => true }, () => true)
    const send = (message: object) => socket.emit('message', JSON.stringify(message))
    return { line: (data: string, lineId: number) => send({ type: 'line', data, lineId }), key: (data: string) => send({ type: 'input', data }), answers: () => replies.filter((m) => m.type === 'accepted' || m.type === 'error') }
}

test('a line sent from a phone while the daemon changes its code is refused and stays on the phone; a key waits for the daemon', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    const phone = phoneOn(terminals)
    expect(terminals.writeInput('sh', 'before', 'control')).toBe(true)
    await expect.poll(() => app.keepsInput).toBe(true)

    phone.line('go on', 1)
    phone.key('\x1b[A')
    expect(phone.answers()).toEqual([{ type: 'error', lineId: 1, reason: 'input_refused', message: expect.any(String) }])
    daemon.holdHello = false
    daemon.release()
    await expect.poll(() => daemon.typed()).toEqual(['before', '\x1b[A'])
    await expect.poll(() => daemon.asked('attach')).toBe(2)
    phone.line('go on', 2)
    expect(phone.answers().at(-1), 'its new screen is not here yet').toMatchObject({ type: 'error', lineId: 2 })

    daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => terminals.behind('sh')).toBeNull()
    phone.line('go on', 3)
    await expect.poll(() => phone.answers().at(-1)).toEqual({ type: 'accepted', lineId: 3 })
    await expect.poll(() => daemon.typed()).toEqual(['before', '\x1b[A', 'go on', '\r'])
})

test('the daemon changes its code between a phone\'s line and its Enter: the phone hears that only the Enter is missing', async () => {
    const written: string[] = []
    let behind: HostBehind | null = null
    const phone = phoneOn({
        events: new EventEmitter(), attachRemote: async () => ({ snapshot: '', cols: COLS, rows: ROWS, detach() {} }), behind: () => behind,
        writeInput: (_id: string, data: string) => written.push(data) > 0
    })
    phone.line('go on', 1)
    behind = 'updating'
    await expect.poll(phone.answers).toEqual([{ type: 'error', lineId: 1, reason: 'input_refused', message: 'Enter was not sent. Check the terminal before sending again.' }])
    expect(written).toEqual(['go on'])
})

test('a daemon that is gone after all does not leave its terminals «changing»', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    expect(terminals.behind('sh')).toBe('updating')
    daemon.stop()
    await expect.poll(() => terminals.awaitsNewShell('sh'), { timeout: 15_000 }).toBe(true)
    expect(terminals.behind('sh')).toBeNull()
})

const prompt = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures/prompts', name), 'utf8').replace(/\s+$/, '').split('\n').join('\r\n')

/** No change of code: the connection drops and comes back, as one to another Mac does. The screen comes when `release` lets it. */
async function droppedOn(screen: string) {
    const daemon = new StandIn()
    daemon.cols = 120
    daemon.rows = 45
    daemon.screen = screen
    await daemon.listen()
    const on = await appOn(daemon, { handsOver: false })
    await on.mirror.flush('sh')
    const drop = async (next: string): Promise<void> => {
        const attached = daemon.asked('attach')
        daemon.screen = next
        daemon.holdAttach = true
        daemon.drop()
        await expect.poll(() => daemon.asked('attach')).toBeGreaterThan(attached)
    }
    const release = (): void => {
        daemon.holdAttach = false
        daemon.release()
    }
    return { daemon, ...on, drop, release }
}

function chatOn(mirror: TerminalMirror, writeInput: (id: string, data: string) => boolean, front: () => Promise<string> = async () => '42'): ConversationService {
    return new ConversationService({
        session: () => ({ cwd: '/w', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput,
        type: async () => true,
        agentProcess: front,
        onChange: () => undefined
    })
}

test('after a dropped connection a card is not answered on the screen from before: the question there may be another one', async () => {
    const [first, second] = [prompt('claude-2.1.322-askuserquestion.txt'), prompt('claude-2.1.348-ask-single.txt')]
    const { daemon, terminals, mirror, drop, release } = await droppedOn(first)
    const chat = chatOn(mirror, (id, data) => terminals.writeInput(id, data))
    const card = async () => (await chat.getConversation('sh')).prompt!
    const shown = await card()
    const highlighted = shown.options.findIndex((option) => option.selected)
    expect(highlighted).toBeGreaterThanOrEqual(0)

    await drop(second)
    expect(await chat.answerPrompt('sh', { signature: shown.signature, optionIndex: highlighted })).toMatchObject({ status: 'rejected' })
    expect(terminals.writeInput('sh', '\r', 'control')).toBe(false)
    expect(daemon.typed(), 'no Enter for a question nobody saw').toEqual([])
    expect(terminals.behind('sh')).toBe('reconnecting')
    expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)

    release()
    await expect.poll(() => terminals.behind('sh')).toBeNull()
    const now = await card()
    expect(now.question).not.toBe(shown.question)
    expect(await chat.answerPrompt('sh', { signature: now.signature, optionIndex: now.options.findIndex((option) => option.selected) })).toEqual({ status: 'answered' })
    await expect.poll(() => daemon.typed()).toEqual(['k', '\r'])
})

test('each terminal is let go of the refusal: when its own screen is back, also after a second drop, or when it has ended', async () => {
    const { daemon, app, terminals, mirror, drop, release } = await droppedOn(BUSY)
    await drop(BUSY)
    // Dropped again before the screen came: the first answer never does.
    await drop(RESTING)
    expect(terminals.behind('sh')).toBe('reconnecting')
    release()
    await expect.poll(() => terminals.behind('sh')).toBeNull()
    expect(mirror.showsBusy('sh')).toBe(false)
    expect(terminals.writeInput('sh', 'go on', 'control')).toBe(true)

    await drop(RESTING)
    const pty = (terminals as any).terminals.get('sh')
    daemon.ended = true
    release()
    await expect.poll(() => mirror.hasExited('sh')).toBe(true)
    expect(app.connected).toBe(true)
    expect([pty.behind, terminals.behind('sh')]).toEqual([null, null])
})

test('waiting for the screen outlasts the wait\'s own limit while a screen is being laid down', async () => {
    const mirror = new TerminalMirror({ events: new EventEmitter(), getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    await mirror.adopt('s', { cols: COLS, rows: ROWS }, BUSY)
    const term = (mirror as any).mirrors.get('s').term
    const write = term.write.bind(term)
    // A parser that is slower than the limit of one second.
    term.write = (data: string, done?: () => void) => setTimeout(() => write(data, done), 1_400)
    const laid = mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
    await mirror.flush('s')
    expect(mirror.showsAwaitingInput('s')).toBe(true)
    await laid
})

test('a screen that is not laid down in time: waiting for it ends, and nothing is typed for anyone until it is there', async () => {
    const { daemon, terminals, mirror } = await droppedOn(ASKING)
    const term = (mirror as any).mirrors.get('sh').term
    const write = term.write.bind(term)
    const held: Array<() => void> = []
    term.write = (data: string, done?: () => void) => void held.push(() => write(data, done))
    daemon.screen = RESTING
    // The daemon cut what this app was too slow to read, and sends the screen again.
    daemon.say({ t: 'gap', id: 'sh', gen: 'one', dropped: 1 })
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await mirror.flush('sh')
    expect(mirror.showsAwaitingInput('sh'), 'still the screen from before').toBe(true)
    expect(terminals.writeInput('sh', '\r', 'control')).toBe(false)
    expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)

    term.write = write
    for (const each of held) each()
    await expect.poll(() => mirror.showsAwaitingInput('sh')).toBe(false)
    await expect.poll(() => terminals.writeInput('sh', 'go on', 'control')).toBe(true)
    await expect.poll(() => daemon.typed()).toEqual(['k', 'go on'])
})

test('a screen that comes back over more output than the parser holds is shown all the same', async () => {
    const s = await watched(ASKING)
    s.poller.tick()
    s.events.emit('output', 's', 'x'.repeat(MORE_THAN_XTERM_KEEPS_WAITING))
    s.pass(1_000)
    await s.again(RESTING)
    expect(s.mirror.showsAwaitingInput('s'), 'the question from before').toBe(false)
    expect(s.mirror.showsIdleInputBox('s')).toBe(true)
    s.pass(1_000)
    expect(s.poller.tick()).toMatchObject([{ sessionId: 's', state: 'idle' }])
    s.events.emit('output', 's', `\x1b[2J\x1b[H${BUSY}`)
    await s.mirror.flush('s')
    expect(s.mirror.showsBusy('s'), 'and what comes next').toBe(true)
})

test('a shell that had ended before the connection dropped does not read as one coming back', async () => {
    const { daemon, terminals, mirror, drop, release } = await droppedOn(RESTING)
    daemon.say({ t: 'exit', id: 'sh', gen: 'one', exitCode: 0 })
    await expect.poll(() => mirror.hasExited('sh')).toBe(true)
    daemon.ended = true
    await drop(RESTING)
    release()
    await expect.poll(() => terminals.behind('sh')).toBeNull()
})

test('a draft for the terminal is not put into a question that came up while it was asked what runs there', async () => {
    const { daemon, terminals, mirror, drop, release } = await droppedOn(RESTING)
    let dropped = false
    const chat = chatOn(mirror, (id, data) => terminals.writeInput(id, data), async () => {
        if (!dropped) {
            dropped = true
            await drop(ASKING)
            release()
            await expect.poll(() => mirror.showsAwaitingInput('sh')).toBe(true)
            await expect.poll(() => terminals.behind('sh')).toBeNull()
        }
        return '42'
    })
    expect(await chat.placeDraftInTerminal('sh', 'my words')).toEqual({ status: 'refused', reason: 'awaiting_input' })
    expect(daemon.typed()).toEqual([])

    await drop(RESTING)
    release()
    await expect.poll(() => terminals.behind('sh')).toBeNull()
    expect(await chat.placeDraftInTerminal('sh', 'my words')).toEqual({ status: 'placed' })
    await expect.poll(() => daemon.typed()).toEqual(['my words'])
})

test('a typed answer stops before its Enter when the screen was laid down again after its words', async () => {
    const DOWN = '\x1b[B'
    for (const redrawn of [false, true]) {
        const [cols, rows] = [120, 45]
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols, rows }), hasTerminal: () => true } as never)
        const lines = prompt('claude-2.1.348-ask-single.txt').split('\r\n')
        const options = lines.flatMap((line, i) => (/^\s+(❯ )?\s*\d\. /.test(line) ? [i] : []))
        expect(options).toHaveLength(3)
        let at = 0
        const draw = (): void => {
            const shown = lines.map((line, i) => (options.includes(i) ? line.replace(/^\s+(❯ )?\s*(?=\d\. )/, i === options[at] ? '  ❯ ' : '    ') : line))
            events.emit('output', 's', `\x1b[2J\x1b[H${shown.join('\r\n')}`)
        }
        events.emit('created', 's', cols, rows)
        draw()
        const pressed: string[] = []
        const chat = chatOn(mirror, (_id, data) => {
            pressed.push(data)
            if (data === DOWN) {
                at++
                draw()
            } else if (data === 'my words' && redrawn) void mirror.adopt('s', { cols, rows }, ASKING)
            return true
        })
        const card = (await chat.getConversation('s')).prompt!
        const answered = await chat.answerPrompt('s', { signature: card.signature, customText: 'my words' })
        expect(answered).toMatchObject(redrawn ? { status: 'rejected', reason: 'prompt_changed' } : { status: 'answered' })
        expect(pressed).toEqual([DOWN, DOWN, 'my words', ...(redrawn ? [] : ['\r'])])
    }
})

test('keys sent on their own stop when the screen they were chosen on is gone', async () => {
    const DOWN = '\x1b[B'
    for (const when of ['never', 'between two keys', 'before the first'] as const) {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
        events.emit('created', 's', COLS, ROWS)
        events.emit('output', 's', ASKING)
        await mirror.flush('s')
        const lay = (): Promise<void> => mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
        let behind: HostBehind | null = null
        if (when === 'before the first') {
            behind = 'reconnecting'
            void lay().then(() => (behind = null))
        }
        const writes: string[] = []
        const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
        const service = new ControlApiService({
            store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
            broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
            terminals: {
                events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
                foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10', behind: () => behind,
                writeInput: (_id: string, value: string) => {
                    writes.push(value)
                    if (when === 'between two keys' && writes.length === 1) void lay()
                    return true
                }
            }
        } as unknown as ControlApiDeps)
        const sent = service.sendInput('s', { keys: ['down', 'enter'] })
        if (when === 'never') await sent
        else await expect(sent, when).rejects.toMatchObject({ status: 409, code: 'host_reconnecting', details: { written: when === 'between two keys' } })
        expect(writes, when).toEqual({ never: [DOWN, '\r'], 'between two keys': [DOWN], 'before the first': [] }[when])
    }
})

test('a session closed or released between two keys is answered as that, not as a connection coming back', async () => {
    for (const [how, answer] of [['closed', { status: 404 }], ['released', { status: 409, code: 'disconnected' }]] as const) {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
        events.emit('created', 's', COLS, ROWS)
        await mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
        const session = { id: 's', initialCommand: 'claude', cliToolName: 'claude' }
        const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [session] }] }
        const writes: string[] = []
        const service: ControlApiService = new ControlApiService({
            store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
            broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
            terminals: {
                events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
                foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10', behind: () => null,
                writeInput: (_id: string, value: string) => {
                    writes.push(value)
                    service.endControlGeneration('s')
                    if (how === 'closed') {
                        state.workspaces = [{ id: 'ws', name: 'ws', path: '/', sessions: [] }]
                        mirror.detach('s')
                    } else void mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
                    return true
                }
            }
        } as unknown as ControlApiDeps)
        await expect(service.sendInput('s', { keys: ['down', 'enter'] }), how).rejects.toMatchObject(answer)
        expect(writes, how).toEqual(['\x1b[B'])
    }
})

/** The first call's key brings a new screen; the second was sent before it, and waits its turn behind the first. */
async function twoKeyCalls(startsLater: boolean): Promise<{ writes: string[]; second: unknown }> {
    const events = new EventEmitter()
    let there = !startsLater
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => there } as never)
    const start = async (): Promise<void> => {
        events.emit('created', 's', COLS, ROWS)
        await mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
        there = true
    }
    if (!startsLater) await start()
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const writes: string[] = []
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
        terminals: {
            events, hasTerminal: () => there, attachedPty: () => 'pty', hasChildProcess: async () => true,
            foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10', behind: () => null,
            writeInput: (_id: string, value: string) => {
                writes.push(value)
                if (!startsLater && writes.length === 1) void mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
                return true
            }
        }
    } as unknown as ControlApiDeps)
    const first = service.sendInput('s', { keys: ['down'] })
    const second = service.sendInput('s', { keys: ['enter'] }).then(() => 'typed', (e) => ({ code: e.code, written: e.details?.written }))
    if (startsLater) {
        await start()
        events.emit('created', 's', COLS, ROWS)
    }
    await first
    return { writes, second: await second }
}

test('a key that waited its turn is for the screen it was sent on, not for the one laid down meanwhile', async () => {
    expect(await twoKeyCalls(false)).toEqual({ writes: ['\x1b[B'], second: { code: 'host_reconnecting', written: false } })
})

test('keys sent before the terminal is there go in once it is', async () => {
    expect(await twoKeyCalls(true)).toEqual({ writes: ['\x1b[B', '\r'], second: 'typed' })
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

/** One terminal whose daemon changes its code once `changesAfter` writes went in, for `lasts` ms. */
function api(changesAfter: number, why: HostBehind = 'updating', lasts = Infinity) {
    const writes: string[] = []
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    let since = 0
    const changing = (): boolean => {
        if (writes.length < changesAfter) return false
        since ||= Date.now()
        return Date.now() - since < lasts
    }
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
            foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10', behind: () => (changing() ? why : null), noticeInterruptedSince: () => false,
            writeInput: (_id: string, value: string) => !changing() && writes.push(value) > 0
        },
        mirror: new Proxy({
            attach() {}, flush: async () => !changing(), lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }),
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

    const dropped = api(0, 'reconnecting')
    await expect(dropped.service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ status: 409, code: 'host_reconnecting', details: { written: false } })
    expect(await dropped.service.typeIntoLoop('s', 'go on', 'claude')).toBe('reconnecting')
    expect(dropped.writes).toEqual([])
})

test('an Enter that waits to hear what reads its line does not go in once the daemon changes its code: whoever pressed it is told', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    const inside = terminals as any
    let readerKnown = (): void => undefined
    inside.cliTracker = { noteOutput() {}, processInput: (_id: string, data: string, entered: (start: object) => void) => { if (data === '\r') entered({ typed: 'claude' }) } }
    inside.submitterOf = () => new Promise((resolve) => { readerKnown = () => resolve((enter: string) => inside.writePty('sh', inside.terminals.get('sh'), enter)) })
    expect(terminals.writeInput('sh', 'claude', 'control')).toBe(true)
    expect(terminals.writeInput('sh', '\r', 'control')).toBe(true)
    const refused = terminals.heldRefused('sh')
    expect(terminals.writeInput('sh', 'k', 'keys' as never)).toBe(true)
    await expect.poll(() => app.keepsInput).toBe(true)
    readerKnown()
    expect(await refused).toBe('updating')
    expect(await terminals.heldRefused('sh'), 'nothing waits any more').toBeNull()
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => daemon.typed(), 'a person\'s key goes in').toEqual(['claude', 'k'])
})

test('keys that came too late in several terminals are told of in one line that names each', () => {
    expect(keysTooLate(['build'])).toMatch(/^Not sent in «build» — /)
    expect(keysTooLate(['build', 'Login fix'])).toMatch(/^Not sent in «build», «Login fix» — /)
})

test('the API and a loop say so of an Enter that was left out', async () => {
    const leftOut = (): ReturnType<typeof api> => {
        const one = api(Infinity)
        ;(one.service as unknown as { deps: { terminals: { heldRefused?: unknown } } }).deps.terminals.heldRefused = async () => 'updating'
        return one
    }
    const [text, key, loop] = [leftOut(), leftOut(), leftOut()]
    await expect(text.service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ status: 409, code: 'host_updating', details: { written: true } })
    await expect(key.service.sendInput('s', { keys: ['enter'] })).rejects.toMatchObject({ code: 'host_updating', details: { written: true } })
    expect(await loop.service.typeIntoLoop('s', 'go on', 'claude')).toBe('stuck')
    expect(text.writes, 'and it is not pressed again by itself').toEqual(['go on', '\r'])
})

test('the daemon changes its code right after the Enter: what became of the text is read once its screen is back', async () => {
    const back = [api(2, 'updating', 1_500), api(2, 'reconnecting', 1_500)]
    const gone = [api(2), api(2)]
    const [sent, inLoop, unknown, unknownInLoop] = await Promise.all([
        back[0].service.sendInput('s', { text: 'go on' }), back[1].service.typeIntoLoop('s', 'go on', 'claude'),
        gone[0].service.sendInput('s', { text: 'go on' }).then(() => 'sent', (e) => [e.code, e.details]), gone[1].service.typeIntoLoop('s', 'go on', 'claude')
    ])
    expect(sent, 'only one that did not go in says so').not.toHaveProperty('submitted')
    expect(inLoop).toBe('submitted')
    expect([unknown, unknownInLoop], 'it does not come back: neither sent nor to be sent again').toEqual([['outcome_unknown', { written: true }], 'unknown'])
    for (const { writes } of [...back, ...gone]) expect(writes).toEqual(['go on', '\r'])
})

test('the daemon changes its code while a notice goes in: read on the screen that comes back, and never typed twice', async () => {
    const notice = (one: ReturnType<typeof api>) => one.service.typeForChat('s', 'go on', undefined, 'claude', { noticeSince: 0 }).then((sent) => (sent ? 'sent' : 'left'), (e) => [e.code, e.details])
    const [before, beforeEnter, afterEnter, gone] = [api(0), api(1, 'updating', 1_500), api(2, 'reconnecting', 1_500), api(2)]
    expect(await Promise.all([before, beforeEnter, afterEnter, gone].map(notice))).toEqual([
        ['host_updating', { written: false }], 'sent', 'sent', ['outcome_unknown', { written: true }]
    ])
    expect(before.writes).toEqual([])
    for (const { writes } of [beforeEnter, afterEnter, gone]) expect(writes).toEqual(['go on', '\r'])
})

test('a question on the screen that came back does not get a notice\'s Enter', async () => {
    for (const comesBackAs of [RESTING, ASKING]) {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
        events.emit('created', 's', COLS, ROWS)
        events.emit('output', 's', RESTING)
        await mirror.flush('s')
        const writes: string[] = []
        let shellAsks = 0
        const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
        const front = async (): Promise<string> => {
            // while the last look before the Enter asks what runs in front
            if (writes.length === 1 && ++shellAsks === 1) await mirror.adopt('s', { cols: COLS, rows: ROWS }, comesBackAs)
            return '42:10'
        }
        const service = new ControlApiService({
            store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
            broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
            terminals: {
                events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true, behind: () => null, noticeInterruptedSince: () => false,
                foregroundProgram: front, foregroundBotProcess: front, writeInput: (_id: string, value: string) => writes.push(value) > 0
            }
        } as unknown as ControlApiDeps)
        const outcome = await service.typeForChat('s', 'go on', undefined, 'claude', { noticeSince: 0 }).then((sent) => sent, (e) => e.code)
        expect(outcome, 'typed: it is not said to have gone, nor typed again').toBe('outcome_unknown')
        expect(shellAsks, 'what runs in front is asked again on the new screen').toBeGreaterThan(1)
        expect(writes).toEqual(comesBackAs === ASKING ? ['go on'] : ['go on', '\r'])
    }
})

test('a question looked for on the screen from before is looked for again on the one that came back', async () => {
    type Service = ControlApiService
    const WAYS = {
        'a bot is woken': (service: Service) => service.sendInput('s', { text: 'go on', requireForeground: true }).then(() => 'typed', (e) => e.code),
        '/input for an agent': (service: Service) => service.sendInput('s', { text: 'go on', requireForeground: 'not-shell' }).then(() => 'typed', (e) => e.code),
        'a loop': (service: Service) => service.typeIntoLoop('s', 'go on', 'claude')
    }
    for (const [way, type] of Object.entries(WAYS)) {
        for (const from of ['updating', null] as const) {
            const events = new EventEmitter()
            const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
            events.emit('created', 's', COLS, ROWS)
            events.emit('output', 's', RESTING)
            await mirror.flush('s')
            let behind: HostBehind | null = from
            const writes: string[] = []
            const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
            // While it is asked what runs in front, the terminal's own screen comes back.
            const front = async (): Promise<string> => {
                await mirror.adopt('s', { cols: COLS, rows: ROWS }, ASKING)
                behind = null
                return '42:10'
            }
            const service = new ControlApiService({
                store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
                broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
                terminals: {
                    events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
                    foregroundProgram: front, foregroundBotProcess: front, behind: () => behind,
                    writeInput: (_id: string, value: string) => !behind && writes.push(value) > 0
                }
            } as unknown as ControlApiDeps)
            const refused = from ? (way === 'a loop' ? 'updating' : 'host_updating') : way === 'a loop' ? 'asking' : 'awaiting_input'
            expect(await type(service), `${way}, ${from}`).toBe(refused)
            expect(writes, `${way}, ${from}: nothing for a question nobody saw`).toEqual([])
        }
    }
})

test('a screen that came back is looked at with the program in front of it', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    events.emit('created', 's', COLS, ROWS)
    events.emit('output', 's', RESTING)
    await mirror.flush('s')
    const writes: string[] = []
    let looks = 0
    const front = async (): Promise<string | { shellSince: number }> => {
        if (++looks > 1) return { shellSince: 0 }
        await mirror.adopt('s', { cols: COLS, rows: ROWS }, RESTING)
        return '42:10'
    }
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror,
        terminals: {
            events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true, behind: () => null,
            foregroundProgram: front, foregroundBotProcess: front, writeInput: (_id: string, value: string) => writes.push(value) > 0
        }
    } as unknown as ControlApiDeps)
    await expect(service.sendInput('s', { text: 'go on', requireForeground: 'not-shell' })).rejects.toMatchObject({ code: 'no_foreground', details: { written: false } })
    expect(writes).toEqual([])
})

test('a Chat message that waited its turn waits on, unless its text already went in', async () => {
    for (const [written, code] of [[false, 'host_updating'], [true, 'host_updating'], [false, 'host_reconnecting'], [true, 'host_reconnecting']] as const) {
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
                if (changing) throw Object.assign(new Error('changing'), { code, details: { written } })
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
    return { events, mirror, reader, poller, now: () => now, pass: (ms: number) => void (now += ms), again: (history: string) => mirror.adopt('s', { cols: COLS, rows: ROWS }, history) }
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
    const rows = ['Do you trust the files in this folder?', '', '   Yes, I trust this folder', ' ❯ No, exit', '', 'Enter to confirm · Esc to cancel']
    const answer = startupPromptAnswer(rows)!
    expect(answer).toEqual(['\x1b[A', '\r'])
    const pressed: string[] = []
    let changing = true
    let parsed = (): void => undefined
    const stop = watchStartupPrompts(
        {
            rows: rows.length,
            buffer: { active: { baseY: 0, getLine: (row) => ({ translateToString: () => rows[row] }) } },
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

test('a startup question is not read again while its answer is still going in: the arrow twice picks «No, exit»', async () => {
    const options = ['   Yes, I trust this folder', '   No, exit']
    let at = 1
    let chosen: number | null = null
    const rows = (): string[] =>
        chosen === null ? ['Do you trust the files in this folder?', '', ...options.map((row, i) => (i === at ? row.replace('   ', ' ❯ ') : row)), '', 'Enter to confirm · Esc to cancel'] : ['Welcome back']
    let parsed = (): void => undefined
    cleanups.push(
        watchStartupPrompts(
            {
                rows: 6,
                buffer: { active: { baseY: 0, getLine: (row) => ({ translateToString: () => rows()[row] ?? '' }) } },
                onWriteParsed: (listener) => ((parsed = listener), { dispose: () => undefined })
            },
            async (key) => {
                // Main is busy: it takes the key, and the screen shows it, long after it was sent.
                await new Promise((resolve) => setTimeout(resolve, 2_000))
                if (key === '\r') chosen = at
                else at = (at + options.length - 1) % options.length
                return true
            }
        )
    )
    parsed()
    await expect.poll(() => chosen, { timeout: 12_000 }).not.toBeNull()
    expect(options[chosen!]).toContain('Yes')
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

test('a quit asked for while the daemon changes its code waits for it, and names the session a person types in', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    const before = terminals.hostLink()
    await expect.poll(() => app.keepsInput).toBe(true)
    const during = terminals.hostLink()
    expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)
    for (const watch of [before, during]) expect(terminals.typedNotIn(watch)).toEqual(['sh'])
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => daemon.typed()).toEqual(['k'])
    for (const watch of [before, during]) {
        expect(terminals.typedNotIn(watch)).toEqual([])
        expect(terminals.lostHostSince(watch)).toBe(false)
    }
    await expect.poll(() => terminals.hostsBehind()).toEqual([])
})

test('a quit asked for while the daemon changes its code waits for a session that is being ended', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    const watch = terminals.hostLink()
    handlers.get('terminal-kill')!({}, 'sh')
    expect(daemon.asked('kill')).toBe(0)
    expect(terminals.hostsBehind()).toEqual([''])
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => daemon.asked('kill')).toBe(1)
    await expect.poll(() => terminals.hostsBehind()).toEqual([])
    expect(terminals.typedNotIn(watch)).toEqual([])
})

for (const [how, change] of [
    ['is another one when it is back', (daemon: StandIn): void => {
        daemon.generation = 'h'
        daemon.holdHello = false
        daemon.release()
    }],
    ['does not come back', (daemon: StandIn): void => daemon.stop()]
] as const) {
    test(`a daemon that was to change its code and ${how}: a quit names the session to look at`, async () => {
        const daemon = new StandIn()
        await daemon.listen()
        const { app, terminals } = await appOn(daemon)
        await expect.poll(() => app.keepsInput).toBe(true)
        const watch = terminals.hostLink()
        expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)
        change(daemon)
        await expect.poll(() => app.keepsInput, { timeout: 15_000 }).toBe(false)
        expect(daemon.typed()).toEqual([])
        expect(terminals.typedNotIn(watch)).toEqual(['sh'])
        expect(terminals.typedNotIn(terminals.hostLink()), 'the next quit').toEqual([])
    })
}

test('a session ended while the daemon changes its code ends there also when the app had stopped waiting for it', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    daemon.turnsAway = true
    await expect.poll(() => app.keepsInput).toBe(true)
    handlers.get('terminal-kill')!({}, 'sh')
    await expect.poll(() => app.keepsInput, { timeout: 15_000 }).toBe(false)
    expect(daemon.asked('kill')).toBe(0)
    daemon.turnsAway = daemon.holdHello = daemon.holdAttach = false
    await expect.poll(() => daemon.heard.filter((m) => m.t === 'kill'), { timeout: 10_000 }).toEqual([{ t: 'kill', id: 'sh', gen: 'one' }])
    expect(terminals.hostsBehind()).toEqual([])
})

test('a session ended while the daemon changes its code is no matter of another daemon', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    handlers.get('terminal-kill')!({}, 'sh')
    daemon.generation = 'h'
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => app.connected).toBe(true)
    expect(await app.list()).not.toBeNull()
    expect(daemon.asked('kill')).toBe(0)
})

test('the connection goes as the daemon is back: a key is named to a quit, and an ended session ends on the next one', async () => {
    const daemon = new StandIn()
    await daemon.listen()
    const { app, terminals } = await appOn(daemon)
    await expect.poll(() => app.keepsInput).toBe(true)
    const watch = terminals.hostLink()
    expect(terminals.writeInput('sh', 'k', 'keys')).toBe(true)
    handlers.get('terminal-kill')!({}, 'sh')
    const send = app.send.bind(app)
    app.send = (message, left) => {
        if (message.t === 'kill') app.send = send
        return false
    }
    daemon.holdHello = daemon.holdAttach = false
    daemon.release()
    await expect.poll(() => daemon.asked('kill')).toBe(1)
    expect(daemon.typed()).toEqual([])
    expect(terminals.typedNotIn(watch)).toEqual(['sh'])
})
