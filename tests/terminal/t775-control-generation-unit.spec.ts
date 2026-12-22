import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Readable } from 'stream'
import { BotService } from '../../src/main/BotService'
import { REMOTE_AGENT_STARTING } from '../../src/main/remoteResume'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T775 — input belongs to the control generation it was received in. A release, a close and a removal end it, also when
 * the id is used again, the session never carried the AI mark, or the text is a new session's first message.
 */
type Gone = 'close' | 'remove'
interface Write { value: string; to: string }
interface Answer { status: number; body: any }

const PORT = 12345
const stopped = (written: boolean) => ({ status: 409, code: 'disconnected', details: { written } })

type Start = 'question' | 'no terminal' | 'not ready'

function fixture({ marked = true, start }: { marked?: boolean; start?: Start } = {}) {
    const state: Record<string, unknown> = {
        workspaces: [{
            id: 'w', name: 'w', path: __dirname,
            sessions: [{ id: 's', name: 'original', cliToolName: 'claude', ...(marked ? { aiControl: { client: 'first', since: 123 } } : {}) }]
        }]
    }
    const sessions = () => (state.workspaces as Workspace[])[0].sessions
    const store = { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = value } }
    const writes: Write[] = []
    const opened: string[] = []
    const typed = new Map<string, string>()
    const hooks: { afterWrite?: (count: number, id: string) => void; onOpened?: (id: string) => void; flush?: (id: string) => void; asks?: boolean; refuses?: string; dropped?: boolean; starting?: boolean } = {}
    const box = (id: string) => ({ typed: typed.get(id) ?? '' })
    const service = new ControlApiService({
        store,
        terminals: {
            events: new EventEmitter(), hasTerminal: () => start !== 'no terminal', killTerminal() {}, forgetSession() {}, hasChildProcess: () => start !== 'not ready',
            writeInput(id: string, value: string) {
                if (value === hooks.refuses) return false
                writes.push({ value, to: sessions().find(s => s.id === id)?.name ?? 'nobody' })
                typed.set(id, value === '\r' ? '' : (typed.get(id) ?? '') + value)
                const count = writes.length
                queueMicrotask(() => hooks.afterWrite?.(count, id))
                return true
            }
        },
        mirror: {
            attach() {}, detach() {}, flush: (id: string) => hooks.flush?.(id), inputBox: box, hasExited: () => false, lastOutputAt: () => 0, lastScreenChangeAt: () => 0,
            showsBusy: () => false, showsIdleInputBox: () => false, asksQuestion: () => hooks.asks ?? start === 'question', showsAwaitingInput: () => hooks.asks ?? start === 'question', isPartial: () => false
        },
        relations: { forget() {}, recordOpened() {} },
        hookStatus: () => null,
        remoteInputRefusal: () => hooks.dropped ? 'The connection to the host dropped.' : hooks.starting ? REMOTE_AGENT_STARTING : null,
        broadcast(_channel: string, event: { type?: string; sessionId?: string }) {
            if (event.type !== 'opened' || !event.sessionId) return
            opened.push(event.sessionId)
            hooks.onOpened?.(event.sessionId)
        }
    } as unknown as ControlApiDeps)
    const replace = (how: Gone) => {
        if (how === 'close') service.closeSession('s')
        else {
            service.forgetSession('s')
            const [workspace] = store.get('workspaces') as Workspace[]
            store.set('workspaces', [{ ...workspace, sessions: [] as TerminalSession[] }])
        }
        typed.clear()
        return service.openSession({ workspaceId: 'w', name: 'replacement', client: 'other-macs', fixedId: 's', aiMark: false, fromOtherMac: { from: 'fixture' } })
    }
    const server = new ControlApiServer({ service, store, appVersion: 't775' })
    server['boundPort'] = PORT
    const post = async (url: string, body: unknown): Promise<Answer> => {
        const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
            method: 'POST', url, headers: { host: `localhost:${PORT}`, authorization: `Bearer ${server['token']()}` }
        })
        const answer: Answer = { status: 0, body: undefined }
        const res = Object.assign(new EventEmitter(), {
            writeHead(status: number) { answer.status = status },
            end(data: string) { answer.body = JSON.parse(data) }
        })
        await server['handle'](req as never, res as never)
        return answer
    }
    return { service, store, writes, opened, hooks, replace, post }
}

const openWithPrompt = async (f: ReturnType<typeof fixture>, way: string, input: Record<string, unknown> = {}) => {
    const body = { name: 'created', prompt: 'A', ...input }
    const answer = way === 'rest'
        ? await f.post('/v1/sessions', { ...body, workspaceId: 'w' })
        : await f.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_session', arguments: { ...body, workspace_id: 'w' } } })
    return { status: answer.status, result: way === 'rest' ? answer.body : JSON.parse(answer.body.result.content[0].text) }
}

/** Startup gives up after a minute of Date.now(). */
const withFastClock = async <T>(work: () => Promise<T>): Promise<T> => {
    const now = Date.now
    const began = now()
    Date.now = () => began + (now() - began) * 30
    try { return await work() } finally { Date.now = now }
}

const settle = <T>(work: Promise<T>) => work.catch(error => error)

for (const how of ['close', 'remove'] as const) {
    for (const option of [{ controlledOnly: true as const }, {}]) {
        const name = `${how}${option.controlledOnly ? ', controlledOnly' : ''}`

        test(`T775 input waiting its turn does not reach the session reopened with the id (${name})`, async () => {
            const f = fixture()
            const waiting = settle(f.service.sendInput('s', { text: 'echo A', submit: false, ...option }))
            const reopened = f.replace(how)
            expect(await waiting).toMatchObject(stopped(false))
            await reopened
            expect(f.writes).toEqual([])
            await f.service.sendInput('s', { text: 'fresh', submit: false, client: 'other' })
            expect(f.writes).toEqual([{ value: 'fresh', to: 'replacement' }])
        })

        test(`T775 input half typed goes no further into the session reopened with the id (${name})`, async () => {
            for (const input of [{ keys: ['a', 'enter'] }, { text: 'a' }]) {
                const f = fixture()
                let reopened: Promise<unknown> | undefined
                f.hooks.afterWrite = count => { if (count === 1) reopened = f.replace(how) }
                expect(await settle(f.service.sendInput('s', { ...input, ...option }))).toMatchObject(stopped(true))
                await reopened
                expect(f.writes).toEqual([{ value: 'a', to: 'original' }])
            }
        })

        test(`T775 a second input waiting while the first is confirmed does not reach the reopened session (${name})`, async () => {
            const f = fixture()
            let reopened: Promise<unknown> | undefined
            f.hooks.afterWrite = count => { if (count === 2) reopened = f.replace(how) }
            const [first, second] = await Promise.all([
                settle(f.service.sendInput('s', { text: 'A' })), settle(f.service.sendInput('s', { text: 'B', ...option }))
            ])
            await reopened
            expect(first).toMatchObject({ id: 's' })
            expect(second).toMatchObject(stopped(false))
            expect(f.writes).toEqual([{ value: 'A', to: 'original' }, { value: '\r', to: 'original' }])
        })
    }
}

test('T775 a release stops the Chat in a session that never carried the AI mark', async () => {
    for (const release of [(f: ReturnType<typeof fixture>) => f.service.releaseSession('s'), (f: ReturnType<typeof fixture>) => { f.service.clearAiControl('s') }]) {
        const f = fixture({ marked: false })
        f.hooks.afterWrite = count => { if (count === 1) release(f) }
        expect(await settle(f.service.typeForChat('s', 'A'))).toMatchObject(stopped(true))
        expect(f.writes).toEqual([{ value: 'A', to: 'original' }])
        f.hooks.afterWrite = undefined
        await expect(f.service.typeForChat('s', 'B')).resolves.toBe(true)
        expect(f.writes.slice(1).map(write => write.value)).toEqual(['B', '\r'])
    }
})

test('T775 the refusal says the input was stopped by a release, also after another call put the mark back', async () => {
    const f = fixture()
    f.hooks.afterWrite = count => {
        if (count !== 1) return
        f.service.releaseSession('s')
        void f.service['markAiControlled']('s', 'reader')
    }
    const error = await settle(f.service.sendInput('s', { text: 'A' })) as Error
    expect(error.message).toContain('released or closed after this input was received')
    expect(error.message).not.toContain('no longer AI controlled')
})

for (const [when, written] of [['the program starts', false], ['the prompt is typed', true]] as const) {
    test(`T775 a release while ${when} answers the open with its session and the reason, REST and MCP alike`, async () => {
        const answers = await Promise.all(['rest', 'mcp'].map(async way => {
            const f = fixture()
            if (written) f.hooks.afterWrite = (count, id) => { if (count === 1) f.service.releaseSession(id) }
            else f.hooks.onOpened = id => { setTimeout(() => f.service.releaseSession(id), 20) }
            return { f, ...await openWithPrompt(f, way) }
        }))
        for (const { f, status, result } of answers) {
            expect(status).toBeLessThan(300)
            expect(result).toMatchObject({
                session: { id: f.opened[0], aiControlled: false }, terminalStarted: true, promptSent: false,
                promptRefused: { status: 409, code: 'disconnected', written }
            })
            expect(result.note).toContain('disconnected')
            expect(f.opened).toHaveLength(1)
            expect(f.writes).toEqual(written ? [{ value: 'A', to: 'created' }] : [])
        }
    })
}

const PART_TYPED = 'Part of it was already typed; read the screen before sending again.'

for (const [part, refuses, written] of [['text', 'A', false], ['Enter', '\r', true]] as const) {
    test(`T775 a first prompt whose ${part} the terminal refused answers the open with its session and the reason, REST and MCP alike`, async () => {
        for (const way of ['rest', 'mcp']) {
            const f = fixture()
            f.hooks.refuses = refuses
            const { status, result } = await openWithPrompt(f, way)
            expect(status).toBeLessThan(300)
            expect(result).toMatchObject({
                session: { id: f.opened[0] }, terminalStarted: true, promptSent: false,
                promptRefused: { status: 409, code: 'not_started', written }
            })
            expect(result.promptRefused.message.includes(PART_TYPED)).toBe(written)
            expect(f.writes).toEqual(written ? [{ value: 'A', to: 'created' }] : [])
        }
    })
}

test('T775 a first prompt refused because the agent is started again answers the open with its session and the reason, REST and MCP alike', async () => {
    for (const way of ['rest', 'mcp']) {
        const f = fixture()
        f.hooks.starting = true
        const { status, result } = await openWithPrompt(f, way)
        expect(status).toBeLessThan(300)
        expect(result).toMatchObject({
            session: { id: f.opened[0] }, terminalStarted: true, promptSent: false,
            promptRefused: { status: 409, code: 'agent_starting', message: REMOTE_AGENT_STARTING, written: false }
        })
        expect(f.writes).toEqual([])
    }
})

test('T775 a host already away refuses input with nothing typed', async () => {
    const f = fixture()
    f.hooks.dropped = true
    for (const input of [{ text: 'A' }, { keys: ['enter'] }]) {
        expect(await settle(f.service.sendInput('s', input))).toMatchObject({
            status: 409, code: 'remote_disconnected', message: 'The connection to the host dropped.', details: { written: false }
        })
    }
    expect(f.writes).toEqual([])
})

for (const [code, interrupt] of [
    ['not_started', (f: ReturnType<typeof fixture>, written: boolean) => { f.hooks.refuses = written ? '\r' : 'A' }],
    ['remote_disconnected', (f: ReturnType<typeof fixture>, written: boolean) => {
        if (written) f.hooks.afterWrite = () => { f.hooks.dropped = true }
        else f.hooks.flush = () => { f.hooks.dropped = true }
    }],
    ['agent_starting', (f: ReturnType<typeof fixture>, written: boolean) => {
        if (written) f.hooks.afterWrite = () => { f.hooks.starting = true }
        else f.hooks.flush = () => { f.hooks.starting = true }
    }]
] as const) for (const written of [false, true]) {
    test(`T775 ${code} says in words ${written ? 'that part of the input was typed' : 'nothing about typing when nothing was typed'}`, async () => {
        const f = fixture()
        interrupt(f, written)
        const error = await settle(f.service.sendInput('s', { text: 'A' })) as Error
        expect(error).toMatchObject({ status: 409, code, details: { written } })
        expect(error.message.endsWith(PART_TYPED)).toBe(written)
        expect(f.writes.map(write => write.value)).toEqual(written ? ['A'] : [])
    })
}

test('T775 a new session\'s prompt is sent when nobody releases it', async () => {
    const f = fixture()
    const result = await f.service.openSession({ workspaceId: 'w', name: 'created', client: 'sender', prompt: 'A' })
    expect(result).toMatchObject({ promptSent: true })
    expect(result).not.toHaveProperty('promptRefused')
    expect(f.writes.map(write => write.value)).toEqual(['A', '\r'])
})

const askWhenPromptIsPrepared = (f: ReturnType<typeof fixture>, released: boolean) => {
    const start = f.service['waitForStartup'].bind(f.service)
    f.service['waitForStartup'] = async (...args) => {
        const ready = await start(...args)
        f.hooks.flush = id => {
            f.hooks.asks = true
            if (released) f.service.releaseSession(id)
            f.hooks.flush = undefined
        }
        return ready
    }
}

for (const way of ['rest', 'mcp']) {
    test(`T775 a release while the first prompt is prepared is the answer, not the question drawn with it (${way})`, async () => {
        const f = fixture()
        askWhenPromptIsPrepared(f, true)
        const { status, result } = await openWithPrompt(f, way)
        expect(status).toBeLessThan(300)
        expect(result).toMatchObject({
            session: { id: f.opened[0], aiControlled: false }, promptSent: false,
            promptRefused: { status: 409, code: 'disconnected', written: false }
        })
        expect(f.writes).toEqual([])
    })
}

test('T775 a question drawn while the first prompt is prepared still answers awaiting_input without a release', async () => {
    const f = fixture()
    askWhenPromptIsPrepared(f, false)
    const { result } = await openWithPrompt(f, 'rest', { refuseDraft: true })
    expect(result).toMatchObject({ promptSent: false, promptRefused: { status: 409, code: 'awaiting_input' } })
    expect(f.writes).toEqual([])
})

test('T775 a fork released while its first message is prepared says released, not the question drawn with it', async () => {
    const f = fixture()
    askWhenPromptIsPrepared(f, true)
    const result = await f.service.openFork({
        parentId: 's', name: 'fork', command: 'claude', prompt: 'A', agent: 'claude', cliCommand: 'claude', aiClient: 'sender'
    } as Parameters<ControlApiService['openFork']>[0])
    expect(result).toMatchObject({ messageSent: false, note: expect.stringContaining('released or closed') })
    expect(f.writes).toEqual([])
})

test('T775 a release while a fork starts keeps its first message out', async () => {
    const f = fixture()
    const result = await f.service.openFork({
        parentId: 's', name: 'fork', command: 'claude', prompt: 'A', agent: 'claude', cliCommand: 'claude', aiClient: 'sender',
        onOpened: (id: string) => { setTimeout(() => f.service.releaseSession(id), 20) }
    } as Parameters<ControlApiService['openFork']>[0])
    expect(result).toMatchObject({ messageSent: false, note: expect.stringContaining('released') })
    expect(f.writes).toEqual([])
})

const startNotes: Record<Start, string> = {
    question: 'The program is asking a question (for example whether to trust this folder), so the prompt was not sent. ' +
        'Read the screen, answer it with send_input keys (e.g. ["down","enter"]), then send the prompt.',
    'no terminal': 'The session was added but CLI Manager did not start its terminal yet. Is the main window open?',
    'not ready': 'The program did not finish starting within a minute, so the prompt was not sent. Read the screen, then send the prompt with send_input.'
}
for (const start of ['question', 'no terminal', 'not ready'] as const) {
    const open = (released: boolean) => {
        const all = () => Promise.all(['rest', 'mcp'].map(async way => {
            const f = fixture({ start })
            if (released) f.hooks.onOpened = id => { setTimeout(() => f.service.releaseSession(id), 20) }
            return { f, ...await openWithPrompt(f, way, { command: 'claude' }) }
        }))
        return start === 'not ready' ? withFastClock(all) : all()
    }

    test(`T775 a release while a new session starts is the answer, not «${start}», REST and MCP alike`, async () => {
        for (const { f, status, result } of await open(true)) {
            expect(status).toBeLessThan(300)
            expect(result).toMatchObject({
                session: { id: f.opened[0], aiControlled: false }, terminalStarted: start !== 'no terminal', promptSent: false,
                promptRefused: { status: 409, code: 'disconnected', written: false }
            })
            expect(result.note).toBe(`The prompt was not sent — disconnected: ${result.promptRefused.message}`)
            expect(f.writes).toEqual([])
        }
    })

    test(`T775 «${start}» without a release answers as before, REST and MCP alike`, async () => {
        for (const { f, result } of await open(false)) {
            expect(result).toMatchObject({ session: { id: f.opened[0], aiControlled: true }, terminalStarted: start !== 'no terminal', promptSent: false })
            expect(result.note).toBe(startNotes[start])
            expect(result).not.toHaveProperty('promptRefused')
            expect(f.writes).toEqual([])
        }
    })
}

test('T775 a fork that starts with a question says released only when it was', async () => {
    const [released, asked] = await Promise.all([true, false].map(async release => {
        const f = fixture({ start: 'question' })
        const result = await f.service.openFork({
            parentId: 's', name: 'fork', command: 'claude', prompt: 'A', agent: 'claude', cliCommand: 'claude', aiClient: 'sender',
            onOpened: (id: string) => { if (release) setTimeout(() => f.service.releaseSession(id), 20) }
        } as Parameters<ControlApiService['openFork']>[0])
        expect(f.writes).toEqual([])
        return result
    }))
    expect(released).toMatchObject({ messageSent: false, note: expect.stringContaining('released or closed') })
    expect(asked).toMatchObject({
        messageSent: false,
        note: 'The new session is asking a question, so the first message was not sent. Answer it there, then send the message.'
    })
})

for (const start of ['question', 'not ready', 'no terminal'] as const) {
    test(`T775 a scheduled bot run released while its session starts («${start}») ${start === 'no terminal' ? 'names no session, which was closed' : 'names the open session'}`, async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 't775-bots-'))
        fs.mkdirSync(path.join(root, 'review'))
        fs.writeFileSync(path.join(root, 'review', 'SOUL.md'), 'Reviews')
        try {
            const f = fixture({ start })
            f.hooks.onOpened = id => { setTimeout(() => f.service.releaseSession(id), 20) }
            const closed: string[] = []
            const bots = new BotService({
                root: () => root, sessions: () => [], close: (id: string) => { closed.push(id) },
                open: async (input: { name: string; command: string; bot: string; client: string; prompt: string; guard: object }) => {
                    const { session, ...result } = await f.service.openSession({
                        workspaceId: 'w', name: input.name, command: input.command, bot: input.bot, client: input.client,
                        prompt: input.prompt, promptGuard: { refuseDraft: true, ...input.guard }
                    })
                    return { ...result, sessionId: session.id }
                }
            } as unknown as ConstructorParameters<typeof BotService>[0])
            const errors: unknown[] = []
            const wake = (why: 'autocron' | 'webhook') => bots.wake('review', 'A', why, { client: why }).catch(error => { errors.push(error); throw error })
            const job = { id: 'job', name: 'nightly', mode: 'bot', bot: 'review', prompt: 'A', enabled: true }
            f.store.set('autocrons', [job])
            const runs = new CronStore(f.store as unknown as ConstructorParameters<typeof CronStore>[0])
            const cron = new CronService({
                apiOn: () => true, store: runs, notify() {}, bots: { exists: () => true, wake: () => wake('autocron') }
            } as unknown as ConstructorParameters<typeof CronService>[0])
            const work = async () => {
                await cron['run'](job as unknown as Parameters<CronService['run']>[0], { plannedAt: 1, trigger: 'manual', missedCount: 0 })
                if (start === 'question') await wake('webhook').catch(() => {})
            }
            await (start === 'not ready' ? withFastClock(work) : work())

            const [run, ...others] = runs.runs('job')
            expect(others).toEqual([])
            expect(run.status).toBe('failed')
            expect(run.sessionId).toBe(start === 'no terminal' ? undefined : f.opened[0])
            expect(closed).toEqual(start === 'no terminal' ? [f.opened[0]] : [])
            expect(errors).toHaveLength(start === 'question' ? 2 : 1)
            errors.forEach((error, n) => expect(error).toMatchObject(start === 'no terminal'
                ? { status: 409, code: 'not_started' }
                : { status: 409, code: 'disconnected', details: { sessionId: f.opened[n], written: false } }))
            expect(f.opened).toHaveLength(errors.length)
            expect(f.writes).toEqual([])
        } finally { fs.rmSync(root, { recursive: true, force: true }) }
    })
}
