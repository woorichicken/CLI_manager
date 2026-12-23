import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import * as lines from '../../src/main/screenLines'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { COLS, FRAME_MS, recorded, ROWS, snowfall } from './fixtures/claude-snow'

/**
 * T854 — Claude Code's seasonal snow redraws the screen every 160 ms, so «quiet for two seconds» never came: a new
 * session's prompt was not sent («did not finish starting within a minute») and Autocron left one empty session a run.
 * The real TerminalMirror, ControlApiService, and ConversationService over the screens of claude-snow.ts.
 */

/** Date.now runs this much faster; the services' own sleeps do not. */
const FASTER = 20
const SPINNER_GLYPHS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴']
const CODEX_UPDATE_MENU = '\x1b[2J\x1b[H\r\n  Update available! 0.177.0 -> 0.178.0\r\n\r\n› 1. Update now\r\n  2. Skip\r\n  3. Skip until next version\r\n\r\n  enter select\r\n'

const realNow = Date.now
test.beforeEach(() => {
    const began = realNow()
    Date.now = () => began + (realNow() - began) * FASTER
})
test.afterEach(() => { Date.now = realNow })
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const lasting = (ms: number): Promise<void> => sleep(ms / FASTER)

interface Screen { shows: string; decoration?: string[] | 'snow'; child?: boolean }

function app(screen: Screen) {
    const events = new EventEmitter()
    const running = new Set<string>()
    const falling = new Map<string, NodeJS.Timeout>()
    const writes: { id: string; data: string }[] = []
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: __dirname, sessions: [] }] }
    const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
    const terminals = {
        events, hasTerminal: (id: string) => running.has(id), getSize: () => ({ cols: COLS, rows: ROWS }),
        hasChildProcess: async () => screen.child !== false, foregroundProgram: async () => 'claude', attachedPty: (id: string) => id,
        killTerminal: (id: string) => stop(id), forgetSession: () => {}, personTypedSince: () => false,
        writeInput: (id: string, input: string) => {
            writes.push({ id, data: input })
            clearInterval(falling.get(id))
            events.emit('output', id, input === '\r' ? '\x1b[28;3H\x1b[K' : `\x1b[28;3H${input}`)
            return true
        }
    }
    const mirror = new TerminalMirror(terminals as never)
    const start = (id: string): void => {
        running.add(id)
        events.emit('created', id, COLS, ROWS)
        events.emit('output', id, screen.shows)
        if (!screen.decoration) return
        const snow = snowfall(events, mirror, id, screen.decoration === 'snow' ? undefined : screen.decoration)
        falling.set(id, setInterval(snow.frame, FRAME_MS / FASTER))
    }
    const stop = (id: string): void => {
        running.delete(id)
        clearInterval(falling.get(id))
    }
    const service = new ControlApiService({
        store, terminals, mirror, relations: { forget() {}, recordOpened() {} }, hookStatus: () => null,
        broadcast: (_: string, event: { type?: string; sessionId?: string }) => { if (event.type === 'opened') start(event.sessionId!) }
    } as unknown as ControlApiDeps)
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    return {
        service, mirror, writes, sessions, store, start, events,
        end: () => falling.forEach((timer) => clearInterval(timer)),
        add: (session: Partial<TerminalSession>) => {
            const workspaces = data.workspaces as Workspace[]
            workspaces[0].sessions.push({ id: 's', name: 's', cwd: __dirname, type: 'regular', ...session } as TerminalSession)
            start(session.id ?? 's')
        },
        open: (hidden = false) => service.openSession({ workspaceId: 'w', command: 'claude', prompt: 'say hi', client: 'autocron', ...(hidden ? { hidden: true } : {}) }),
        ready: (remote: boolean): Promise<boolean> => service['waitForStartup']('s', true, remote)
    }
}

const IDLE = recorded('idle')
const WORKING = recorded('working')
const TRUST = recorded('trust')

test.describe('T854 a prompt for an agent that starts under snow', () => {
    test('the idle box under snow gets the prompt, once', async () => {
        const a = app({ shows: IDLE, decoration: 'snow' })
        const opened = await a.open()
        a.end()
        expect(opened.note).toBeUndefined()
        expect(opened.promptSent).toBe(true)
        expect(a.writes.map((write) => write.data)).toEqual(['say hi', '\r'])
    })

    for (const remote of [false, true]) {
        const where = remote ? 'on another Mac' : 'on this Mac'
        test(`ready ${where}: the idle box, with and without snow`, async () => {
            for (const decoration of ['snow', undefined] as const) {
                const a = app({ shows: IDLE, decoration })
                a.add({})
                expect(await a.ready(remote), String(decoration)).toBe(true)
                a.end()
            }
        })

        test(`not ready ${where}: a running turn, and a Codex menu that keeps redrawing`, async () => {
            const cases: [string, Screen][] = [
                ['a turn under snow', { shows: WORKING, decoration: 'snow' }],
                ['a turn', { shows: WORKING }],
                ['a Codex menu under decoration', { shows: CODEX_UPDATE_MENU, decoration: 'snow' }]
            ]
            const answers = await Promise.all(cases.map(async ([name, screen]) => {
                const a = app(screen)
                a.add({})
                const ready = await a.ready(remote)
                a.end()
                return [name, ready]
            }))
            expect(answers).toEqual(cases.map(([name]) => [name, false]))
        })
    }

    test('nothing is typed into a trust question, a bare shell or a shell with a progress bar', async () => {
        const cases: Screen[] = [
            { shows: TRUST }, { shows: TRUST, decoration: 'snow' },
            { shows: 'demo % ', child: false }, { shows: 'demo % ', child: false, decoration: 'snow' },
            { shows: 'installing\r\n', decoration: SPINNER_GLYPHS }
        ]
        await Promise.all(cases.map(async (screen, n) => {
            const a = app(screen)
            const opened = await a.open()
            a.end()
            expect(opened.promptSent, String(n)).toBe(false)
            expect(a.writes, String(n)).toEqual([])
        }))
    })
})

test.describe('T854 the same quiet elsewhere', () => {
    test('state and wait: idle under snow, busy in a turn under snow', async () => {
        const idle = app({ shows: IDLE, decoration: 'snow' })
        const working = app({ shows: WORKING, decoration: 'snow' })
        idle.add({})
        working.add({})
        await lasting(4000)
        await Promise.all([idle.mirror.flush('s'), working.mirror.flush('s')])
        expect([idle.service.getSession('s').state, working.service.getSession('s').state]).toEqual(['idle', 'busy'])
        expect(await idle.service.waitForIdle('s', { timeoutMs: 10_000 })).toMatchObject({ timedOut: false })
        idle.end()
        working.end()
    })

    test('a shell drawing braille is still a changing screen', async () => {
        const a = app({ shows: 'installing\r\n', decoration: SPINNER_GLYPHS })
        a.add({})
        await lasting(6000)
        await a.mirror.flush('s')
        expect(Date.now() - (a.mirror.lastScreenChangeAt('s') ?? a.mirror.lastOutputAt('s'))).toBeLessThan(1500)
        a.end()
    })

    test('a flake in the first column hides neither the spinner above it nor makes one', () => {
        const box = ['─'.repeat(40), '❯ ', '─'.repeat(40), '  ? for shortcuts']
        const spinner = '✻ Combobulating… (8s · ↓ 527 tokens)'
        for (const flakes of ['⠂      *', '*   ✻', '✻', '⡀ ⎿  tip']) {
            expect(lines.screenShowsBusy([spinner, flakes, ...box]), flakes).toBe(true)
            expect(lines.screenShowsBusy(['✻ Cogitated for 11s', flakes, ...box]), flakes).toBe(false)
        }
    })

    function chat(a: ReturnType<typeof app>) {
        const typed: string[] = []
        const conversations = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: a.mirror, hasTerminal: () => true, writeInput: () => undefined, onChange: () => undefined, agentProcess: async () => '4242',
            type: async (_: string, text: string) => (typed.push(text), true)
        } as unknown as ConversationServiceDeps)
        return { typed, conversations, poll: (): Promise<void> => (conversations as unknown as { pollRound(): Promise<void> }).pollRound() }
    }

    test('a notice and a queued Chat message go under snow once the turn is over', async () => {
        const a = app({ shows: WORKING, decoration: 'snow' })
        a.add({})
        const c = chat(a)
        await lasting(1000)
        c.conversations.subscribe('s')
        expect(await c.conversations.send('s', 'queued')).toEqual({ status: 'queued' })
        for (let n = 0; n < 10; n++) { await lasting(500); await c.poll() }
        expect(await c.conversations.deliverNotice('s', 'notice', 2000)).toMatchObject({ status: 'waiting', reason: 'working' })
        expect(c.typed).toEqual([])

        a.events.emit('output', 's', `\x1b[2J\x1b[H${IDLE}`)
        for (let n = 0; n < 16 && c.typed.length === 0; n++) { await lasting(500); await c.poll() }
        expect(c.typed).toEqual(['queued'])
        await lasting(3000)
        expect(await c.conversations.deliverNotice('s', 'notice', 2000)).toEqual({ status: 'sent' })
        a.end()
    })
})
