import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import * as lines from '../../src/main/screenLines'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { COLS, FRAME_MS, recorded, recordedChunks, ROWS, snowfall } from './fixtures/claude-snow'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

/**
 * T854 — Claude Code's seasonal snow redraws the screen every 160 ms, so «quiet for two seconds» never came: a new
 * session's prompt was not sent («did not finish starting within a minute») and Autocron left one empty session a run.
 * The real TerminalMirror, ControlApiService, ConversationService and CronService over the screens of claude-snow.ts.
 */

/** Date.now runs this much faster; the services' own sleeps do not. */
const FASTER = 20
const SPINNER_GLYPHS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴']
const UNKNOWN_DECORATION = ['░', '▒']
const CODEX_UPDATE_MENU = '\x1b[2J\x1b[H\r\n  Update available! 0.177.0 -> 0.178.0\r\n\r\n› 1. Update now\r\n  2. Skip\r\n  3. Skip until next version\r\n\r\n  enter select\r\n'

const realNow = (): number => new Date().getTime()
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
        hasChildProcess: async () => screen.child !== false, foregroundProgram: async () => 'claude', foregroundBotProcess: async () => null, attachedPty: (id: string) => id,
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

test.describe('T854 the recorded snow', () => {
    /** The recorded turn is at work from its spinner's first row until the answer's last (16.2 s). */
    const TURN_RUNS_AT_MS = 16_000

    test('ready while it still falls', async () => {
        Date.now = realNow
        const a = app({ shows: '' })
        a.add({})
        const chunks = recordedChunks('snow-idle')
        const began = Date.now()
        let ready: boolean | undefined
        void a.ready(false).then((answer) => { ready = answer })
        while (ready === undefined && chunks.length > 0) {
            while (chunks.length > 0 && chunks[0].t <= Date.now() - began) a.events.emit('output', 's', chunks.shift()!.text)
            await sleep(10)
        }
        expect(ready).toBe(true)
        expect(Date.now() - a.mirror.lastOutputAt('s')).toBeLessThan(2000)
        expect(a.mirror.screen('s').join('')).toMatch(/[\u2800-\u28ff*✻]/)
        expect(a.mirror.showsUnusedInputBox('s')).toBe(true)
    })

    test('not ready in the turn after it', async () => {
        const a = app({ shows: recordedChunks('snow-turn').filter((chunk) => chunk.t <= TURN_RUNS_AT_MS).map((chunk) => chunk.text).join('') })
        a.add({})
        await a.mirror.flush('s')
        expect(a.mirror.showsBusy('s')).toBe(true)
        expect(await a.ready(false)).toBe(false)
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

test.describe('T854 a scheduled run that could not start', () => {
    function cron(a: ReturnType<typeof app>, over: { conversation?: boolean } = {}) {
        const notices: string[] = []
        const service = new CronService({
            store: new CronStore(a.store as never), loops: () => ({ projects: [], sessions: [] }), ensureMainWindow: async () => {}, apiOn: () => true,
            notify: (_: string, text: string) => void notices.push(text), focusSession: () => false,
            openSession: async (input: Parameters<ControlApiService['openSession']>[0]) => {
                const opened = await a.service.openSession({ ...input, path: undefined, workspaceId: 'w', client: 'autocron' })
                return { sessionId: opened.session.id, terminalStarted: opened.terminalStarted, promptSent: opened.promptSent, note: opened.note }
            },
            background: {
                hiddenSessionIds: () => a.service.hiddenSessionIds(), state: () => ({ kind: 'working' }), close: () => null, resume: async () => '', askPerson() {},
                reveal: (id: string) => void a.service.revealSession(id),
                discard: async (id: string) => over.conversation !== true && a.service.closeIfUntouched(id)
            }
        } as unknown as CronServiceDeps)
        const made = service.create({ name: 'sync', schedule: '0 3 * * *', agent: 'claude', cwd: __dirname, prompt: 'say hi' }, 'app')
        if (!made.ok) throw new Error(made.message)
        return { service, notices, run: () => service.runNow(made.cron.id) }
    }

    test('an unknown decoration: each run fails with its reason and leaves no session', async () => {
        const a = app({ shows: IDLE, decoration: UNKNOWN_DECORATION })
        const c = cron(a)
        for (let n = 0; n < 2; n++) {
            const run = await c.run()
            expect(run).toMatchObject({ status: 'failed', note: expect.stringContaining('did not finish starting within a minute') })
        }
        a.end()
        expect(a.sessions()).toEqual([])
        expect(a.writes).toEqual([])
        expect(c.notices).toHaveLength(2)
        expect(c.service.runs('sync')!.map((run) => [run.sessionId, run.note?.endsWith('so it was closed.')])).toEqual([[undefined, true], [undefined, true]])
    })

    test('a trust question, a running turn and a shell are kept and shown', async () => {
        await Promise.all(([{ shows: TRUST }, { shows: WORKING }, { shows: 'zsh: command not found: claude\r\n', child: false }] as Screen[]).map(async (screen, n) => {
            const a = app(screen)
            const run = await cron(a).run()
            a.end()
            expect(run.status, String(n)).toBe('failed')
            expect(a.sessions().map((session) => [session.id, session.hidden]), String(n)).toEqual([[run.sessionId, undefined]])
        }))
    })

    test('closeIfUntouched keeps whatever carries something of anyone\'s', async () => {
        const typedText = `${IDLE}\x1b[28;3Hhalf a thought`
        const asked = `${IDLE}\x1b[14;1H❯ do it\x1b[28;3H`
        const cases: [string, string, Partial<TerminalSession>, boolean][] = [
            ['untouched', IDLE, { hidden: true }, true],
            ['on the lists', IDLE, {}, false],
            ['typed text', typedText, { hidden: true }, false],
            ['a prompt was sent', asked, { hidden: true }, false],
            ['a memo', IDLE, { hidden: true, memo: 'look at this' }, false],
            ['a turn runs', WORKING, { hidden: true }, false],
            ['a trust question', TRUST, { hidden: true }, false],
            ['a shell', 'demo % ', { hidden: true }, false]
        ]
        for (const [name, shows, session, closed] of cases) {
            const a = app({ shows })
            a.add(session)
            expect(await a.service.closeIfUntouched('s'), name).toBe(closed)
            expect(a.sessions().length, name).toBe(closed ? 0 : 1)
        }
    })

    test('a conversation with words is kept whatever the screen shows', async () => {
        const a = app({ shows: IDLE, decoration: UNKNOWN_DECORATION })
        const run = await cron(a, { conversation: true }).run()
        a.end()
        expect(run).toMatchObject({ status: 'failed', sessionId: a.sessions()[0].id })
    })
})
