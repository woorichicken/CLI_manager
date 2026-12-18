import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BotService, type BotOpenInput, type BotServiceDeps, type BotSessionInfo } from '../../src/main/BotService'
import { createBotHome, readBotSession, writeBotSession } from '../../src/main/botHomes'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { ConversationService, type ConversationServiceDeps, type ConversationSessionInfo } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import { stripBotPreamble } from '../../src/main/botPreamble'
import { botPreamble, botPreambleTooLong, withBotPreamble } from '../../src/shared/bots'
import { withThreadBrief } from '../../src/main/threadBrief'
import type { ConversationTurn } from '../../src/shared/conversation'
import { botOwnSession, botRowOfSession, sidebarBots, withBotHomesAsRows } from '../../src/renderer/src/utils/bots'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T614 — a bot is one row you talk to (PR 7, 2026-12-18 「봇 = 한 줄 대화」), without Electron.
 *
 *  - `BotService.open`: the bot's live session as it is; else a session in its home that types nothing — resuming its
 *    last conversation, or a new one (bot.json's command) marked to owe the preamble. Two opens at once, or an open
 *    and a wake, make one session. A terminal that never started: the session is closed, the next open makes a new one.
 *  - The preamble goes once per new conversation, on whichever message is typed first — a person's Chat message or a
 *    wake's line (Codex review 1–3). Decided in the session's typing lane (the real ControlApiService here): a wake and
 *    a Chat message at once carry it once; a refusal or an unsubmitted message gives the mark back; too long with it is
 *    refused and the mark stays (review 8). Not on a `/` command or `!` line. While owed, the conversation is not kept
 *    as the bot's last (review 5). The Chat reads the turn back without it, marked.
 *  - One bot, one session: a bot name for a session is refused (409 bot_sessions_open_from_the_bot), null clears, a
 *    value that is no string is 400 (review 12); MCP `bot_open` and `set_session_bot` the same.
 *  - ⌘[ ] and ⌘⇧[ ] in the Folders view go to a bot's own session, asleep bots skipped (review 6).
 *
 * Fails on the code before this change (6daadd22): `BotService.open`, `stripBotPreamble` and the refusal do not exist;
 * the review's cases fail on 324aa6f3.
 */

const tempDirs: string[] = []
function tempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t614-')))
    tempDirs.push(dir)
    return dir
}
test.afterAll(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const CONVERSATION = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
const OPEN_DELAY_MS = 20

interface Harness {
    root: string
    bots: BotService
    sessions: BotSessionInfo[]
    opened: BotOpenInput[]
    sent: Array<{ sessionId: string; text: string }>
    exited: Set<string>
    deps: BotServiceDeps
    openStarted: { value: boolean }
}

/** Sessions as main gives them to BotService: a bot's session stored in its home workspace unless the test placed it elsewhere. */
function atHome(root: string, list: BotSessionInfo[]): BotSessionInfo[] {
    return list.map((s) => (s.bot && s.workspacePath === undefined ? { ...s, workspacePath: path.join(root, s.bot) } : s))
}

function harness(): Harness {
    const root = tempDir()
    const sessions: BotSessionInfo[] = []
    const opened: BotOpenInput[] = []
    const sent: Array<{ sessionId: string; text: string }> = []
    const exited = new Set<string>()
    const openStarted = { value: true }
    const deps: BotServiceDeps = {
        root: () => root,
        sessions: () => atHome(root, sessions),
        itemCounts: () => ({ open: 0, needsYou: 0 }),
        send: async (sessionId, text) => (sent.push({ sessionId, text }), true),
        open: async (input) => {
            await new Promise((r) => setTimeout(r, OPEN_DELAY_MS))
            opened.push(input)
            const id = `s-open-${opened.length}`
            sessions.push({ id, bot: input.bot, ...(input.preamble ? { botPreamble: true } : {}) })
            return { sessionId: id, terminalStarted: openStarted.value, promptSent: input.prompt !== '' }
        },
        resumeCommand: async (agent, id, command) => `${command ?? agent} --resume ${id}`,
        assign: (sessionId, bot) => {
            const session = sessions.find((s) => s.id === sessionId)!
            if (bot) session.bot = bot
            else delete session.bot
        },
        exited: (sessionId) => exited.has(sessionId),
        close: (sessionId) => {
            const index = sessions.findIndex((s) => s.id === sessionId)
            sessions.splice(index, 1)
        }
    }
    return { root, bots: new BotService(deps), sessions, opened, sent, exited, deps, openStarted }
}

test.describe('T614 BotService.open', () => {
    test('a live session is given back as it is; nothing is opened or typed', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'live', bot: 'ops' })
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 'live', status: 'live' })
        expect(h.opened).toEqual([])
        expect(h.sent).toEqual([])
    })

    test('asleep with a last conversation: resumed, nothing typed, no preamble owed', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops', command: 'claude --model opus' })
        writeBotSession(path.join(h.root, 'ops'), { agent: 'claude', conversationId: CONVERSATION, command: 'claude', at: 1 })
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'resumed' })
        expect(h.opened).toHaveLength(1)
        expect(h.opened[0]).toMatchObject({ command: `claude --model opus --resume ${CONVERSATION}`, prompt: '', bot: 'ops', path: path.join(h.root, 'ops') })
        expect(h.opened[0].preamble).toBeUndefined()
        expect(h.opened[0].conversation).toEqual({ agent: 'claude', id: CONVERSATION, command: 'claude --model opus' })
        expect(h.sent).toEqual([])
    })

    test('asleep for the first time: a new conversation on bot.json\'s command, nothing typed, the preamble owed', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops', command: 'codex -m o3' })
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(h.opened[0]).toMatchObject({ command: 'codex -m o3', prompt: '', preamble: true })
        expect(h.sessions[0].botPreamble).toBe(true)
    })

    test('round 3: a session marked for the bot outside its home is not its session — asleep; open and wake make one in the home', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'elsewhere', bot: 'ops', workspacePath: '/p/elsewhere' })
        expect(h.bots.view('ops').sessionId).toBeNull()
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(h.opened[0]).toMatchObject({ path: path.join(h.root, 'ops') })
        expect(await h.bots.wake('ops', 'hi', 'api', { client: 't614' })).toMatchObject({ status: 'typed', sessionId: 's-open-1' })
        expect(h.sent).toEqual([{ sessionId: 's-open-1', text: 'hi' }])
        // a session marked for it in another folder under the bots folder is not it either
        const g = harness()
        createBotHome(g.root, { name: 'ops' })
        g.sessions.push({ id: 'old', bot: 'ops', workspacePath: path.join(g.root, 'other') })
        await g.bots.wake('ops', 'go', 'api', { client: 't614' })
        expect(g.sent).toEqual([])
        expect(g.opened).toHaveLength(1)
    })

    test('round 4: a mark outside the home comes off on open; its conversation never writes over the home\'s', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const home = path.join(h.root, 'ops')
        const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
        writeBotSession(home, { agent: 'claude', conversationId: CONVERSATION, command: 'claude', at: 1 })
        const old: BotSessionInfo = { id: 'old', bot: 'ops', workspacePath: '/p/elsewhere', cliToolName: 'claude', cliCommand: 'claude' }
        h.sessions.push(old)
        h.bots.noteSession({ ...old, cliSessionId: OTHER })
        expect(readBotSession(home)?.conversationId).toBe(CONVERSATION)
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'resumed' })
        expect(h.sessions.filter((s) => s.bot === 'ops').map((s) => s.id)).toEqual(['s-open-1'])
        expect(old.bot).toBeUndefined()
        old.cliSessionId = OTHER
        h.bots.noteSession(old)
        expect(readBotSession(home)?.conversationId).toBe(CONVERSATION)

        // at start and on reading the list: taken off, the session kept
        const g = harness()
        createBotHome(g.root, { name: 'ops' })
        g.sessions.push({ id: 'stray', bot: 'ops', workspacePath: '/p/elsewhere' }, { id: 'own', bot: 'ops' })
        await g.bots.releaseStrayMarks()
        expect(g.sessions.map((s) => [s.id, s.bot ?? null])).toEqual([['stray', null], ['own', 'ops']])
    })

    test('round 4: the bots folder through a link: a session in the real home is the bot\'s, open makes no second', async () => {
        const real = tempDir()
        const link = path.join(tempDir(), 'bots-link')
        fs.symlinkSync(real, link)
        const h = harness()
        h.deps.root = () => link
        createBotHome(real, { name: 'ops' })
        h.sessions.push({ id: 'live', bot: 'ops', workspacePath: path.join(real, 'ops') })
        expect(h.bots.view('ops').sessionId).toBe('live')
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 'live', status: 'live' })
        expect(await h.bots.wake('ops', 'hi', 'api', { client: 't614' })).toMatchObject({ status: 'typed', sessionId: 'live' })
        expect(h.opened).toEqual([])
        expect(h.sessions.find((s) => s.id === 'live')?.bot).toBe('ops')
        // asleep: the session opens at the real folder
        h.sessions.splice(0)
        await h.bots.open('ops', { client: 't614' })
        expect(h.opened[0].path).toBe(path.join(real, 'ops'))
        // the row: main gives the registered folders at the home, the renderer compares those
        const bot = { name: 'ops', home: path.join(link, 'ops'), homeWorkspacePaths: [path.join(real, 'ops')] }
        const workspaces = [{ id: 'w', name: 'ops', path: path.join(real, 'ops'), createdAt: 1, sessions: [session('live', { bot: 'ops' })] }] as Workspace[]
        expect(botOwnSession(bot, workspaces)?.session.id).toBe('live')
        expect(botOwnSession({ name: 'ops', home: path.join(link, 'ops') }, workspaces)).toBeNull()
    })

    test('a session whose shell has exited is closed and a new one opened', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'dead', bot: 'ops' })
        h.exited.add('dead')
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(h.sessions.map((s) => s.id)).toEqual(['s-open-1'])
    })

    test('a terminal that never started: 409 not_started, the session closed, the next open or wake makes a new one', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.openStarted.value = false
        await expect(h.bots.open('ops', { client: 't614' })).rejects.toMatchObject({ status: 409, code: 'not_started' })
        expect(h.sessions).toEqual([])
        await expect(h.bots.wake('ops', 'hi', 'api', { client: 't614' })).rejects.toMatchObject({ status: 409, code: 'not_started' })
        expect(h.sessions).toEqual([])
        h.openStarted.value = true
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-3', status: 'opened' })
        expect(h.sessions.map((s) => s.id)).toEqual(['s-open-3'])
        await expect(h.bots.open('ghost', { client: 't614' })).rejects.toMatchObject({ status: 404, code: 'bot_not_found' })
        await expect(h.bots.open('Bad Name', { client: 't614' })).rejects.toMatchObject({ status: 400, code: 'bad_name' })
    })

    test('a name or a bot value that is no string is 400 bad_request', async () => {
        const h = harness()
        createBotHome(h.root, { name: '123' })
        h.sessions.push({ id: 'b' })
        for (const name of [123, {}, null, undefined]) {
            await expect(h.bots.open(name, { client: 't614' })).rejects.toMatchObject({ status: 400, code: 'bad_request' })
            await expect(h.bots.wake(name, 'hi', 'api', { client: 't614' })).rejects.toMatchObject({ status: 400, code: 'bad_request' })
        }
        for (const bot of [1, {}, [], true]) {
            await expect(h.bots.setSessionBot('b', bot)).rejects.toMatchObject({ status: 400, code: 'bad_request' })
        }
        expect(h.opened).toEqual([])
    })

    test('two opens at once make one session; the second is given it live', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const [a, b] = await Promise.all([h.bots.open('ops', { client: 't614' }), h.bots.open('ops', { client: 't614' })])
        expect(a).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(b).toEqual({ sessionId: 's-open-1', status: 'live' })
        expect(h.opened).toHaveLength(1)
    })

    test('an open and a wake at once make one session; the wake\'s line, typed first into the new conversation, is the one the preamble goes on — sent as written, put in front where it is typed', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const [opened, woke] = await Promise.all([h.bots.open('ops', { client: 't614' }), h.bots.wake('ops', 'look at the queue', 'api', { client: 't614' })])
        expect(opened).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(woke).toMatchObject({ status: 'typed', sessionId: 's-open-1', promptSent: true })
        expect(h.opened).toHaveLength(1)
        expect(h.sent).toEqual([{ sessionId: 's-open-1', text: 'look at the queue' }])
    })

    test('a wake that opens a new conversation: its line goes as written, the session made owing the preamble (it is put in front where typed)', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        await h.bots.wake('ops', 'hi', 'api', { client: 't614' })
        expect(h.opened[0]).toMatchObject({ prompt: 'hi', preamble: true })
    })

    test('a wake that resumes owes no preamble', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        writeBotSession(path.join(h.root, 'ops'), { agent: 'claude', conversationId: CONVERSATION, command: 'claude', at: 1 })
        await h.bots.wake('ops', 'hi', 'api', { client: 't614' })
        expect(h.opened[0]).toMatchObject({ prompt: 'hi' })
        expect(h.opened[0].preamble).toBeUndefined()
    })

    test('while the preamble is owed the conversation is not kept as the bot\'s last; once it went, it is', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const home = path.join(h.root, 'ops')
        const session: BotSessionInfo = { id: 'fresh', bot: 'ops', cliToolName: 'claude', cliSessionId: CONVERSATION, cliCommand: 'claude', botPreamble: true }
        h.sessions.push(session)
        h.bots.noteSession(session)
        expect(fs.existsSync(path.join(home, '.climanager', 'session.json'))).toBe(false)
        delete session.botPreamble
        h.bots.noteSession(session)
        expect(JSON.parse(fs.readFileSync(path.join(home, '.climanager', 'session.json'), 'utf8'))).toMatchObject({ agent: 'claude', conversationId: CONVERSATION })
    })
})

test.describe('T614 one bot, one session', () => {
    test('a bot name for a session is refused; null, "" and none clear the mark and keep the session', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'a', bot: 'ops' }, { id: 'b' })
        for (const name of ['ops', 'other']) {
            const refused = await h.bots.setSessionBot('b', name).catch((error: unknown) => error)
            expect(refused).toBeInstanceOf(ControlApiError)
            expect(refused).toMatchObject({ status: 409, code: 'bot_sessions_open_from_the_bot' })
            expect((refused as Error).message).toBe("A bot's session is opened from its row (POST /v1/bots/:name/open or wake), in its home.")
        }
        for (const clear of [null, '', 'none']) {
            h.sessions[0].bot = 'ops'
            expect(await h.bots.setSessionBot('a', clear)).toEqual({ sessionId: 'a', bot: null })
            expect(h.sessions.map((s) => s.id)).toEqual(['a', 'b'])
        }
    })

    test('MCP: bot_open opens; set_session_bot with a name is a tool error with the code, null clears', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [{ id: 'plain', name: 'p' }] }] }
        const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const quiet = new Proxy({}, { get: () => () => false })
        const api = new ControlApiService({
            store,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            remoteHosts: () => [],
            bots: () => h.bots
        } as unknown as ControlApiDeps)
        h.deps.sessions = () => atHome(h.root, ((data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[]).concat(h.sessions))
        const call = async (name: string, args: Record<string, unknown>) => {
            const parsed = (await handleMcpBody(api, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), '1.0', 't614', new AbortController().signal)) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return { text: parsed.result.content[0].text, isError: parsed.result.isError === true }
        }
        const opened = await call('bot_open', { name: 'ops' })
        expect(opened.isError).toBe(false)
        expect(JSON.parse(opened.text)).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(JSON.parse((await call('bot_open', { name: 'ops' })).text)).toEqual({ sessionId: 's-open-1', status: 'live' })
        const marked = await call('set_session_bot', { session_id: 'plain', bot: 'ops' })
        expect(marked.isError).toBe(true)
        expect(marked.text).toContain('bot_sessions_open_from_the_bot')
        const cleared = await call('set_session_bot', { session_id: 'plain', bot: null })
        expect(cleared.isError).toBe(false)
    })
})

const RULE = '─'.repeat(98)
const IDLE = ['⏺ ready', '', RULE, '❯ ', RULE, '  ⏵⏵ accept edits on'].join('\n')

async function mirrorShowing(id: string, screen: string): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', id, 100, 30)
    events.emit('output', id, screen.replace(/\n/g, '\r\n'))
    await mirror.flush(id)
    return mirror
}

function writeTranscript(file: string, cwd: string, id: string, rows: Array<{ role: 'user' | 'assistant'; text: string }>): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let parent: string | null = null
    const lines = rows.map((row, i) => {
        const uuid = `u-${i}`
        const line = { type: row.role, uuid, parentUuid: parent, timestamp: `2026-12-18T10:00:0${i}.000Z`, sessionId: id, cwd, message: { role: row.role, content: row.role === 'user' ? row.text : [{ type: 'text', text: row.text }] } }
        parent = uuid
        return JSON.stringify(line)
    })
    fs.writeFileSync(file, lines.join('\n') + '\n')
}

interface Lane {
    api: ControlApiService
    data: Record<string, unknown>
    /** The lines Enter submitted, in order. */
    submitted: string[]
    /** Enters to lose before one takes (the line stays in the box). */
    loseEnters: { value: number }
    stored(): TerminalSession
    /** Empties the input box (a person deleting what was left there). */
    clearBox(): void
    /** Whether the conversation holds the person's words — what ConversationService.holdsPersonWords reads. */
    started: { value: () => boolean }
}

/** The real ControlApiService typing lane over a fake terminal: a line typed, Enter submits it and empties the box. */
function lane(sessionExtra: Partial<TerminalSession>, bots?: () => BotService): Lane {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'ops', path: '/b/ops', sessions: [{ id: 'bot', name: 'ops', cwd: '/b/ops', cliToolName: 'claude', ...sessionExtra }] }]
    }
    let line = ''
    const submitted: string[] = []
    const loseEnters = { value: 0 }
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: () => true,
        writeInput: (_id: string, chunk: string) => {
            if (chunk !== '\r') {
                line += chunk
                return
            }
            if (loseEnters.value > 0) {
                loseEnters.value--
                return
            }
            if (line) submitted.push(line)
            line = ''
        }
    })
    const mirror = new Proxy(
        {
            flush: async () => undefined,
            hasExited: () => false,
            asksQuestion: () => false,
            showsAwaitingInput: () => false,
            bracketedPaste: () => false,
            inputBox: () => ({ typed: line, typedRows: line ? 1 : 0 }),
            codexInput: () => null,
            opencodeInput: () => null
        },
        { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }
    )
    const quiet = new Proxy({}, { get: () => () => false })
    const started = { value: (): boolean => false }
    const api = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        botConversationStarted: () => started.value(),
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        ...(bots ? { bots } : {})
    } as unknown as ControlApiDeps)
    const stored = (): TerminalSession => (data.workspaces as Workspace[])[0].sessions[0]
    return { api, data, submitted, loseEnters, stored, clearBox: () => void (line = ''), started }
}

interface ChatSetup {
    service: ConversationService
    /** What reached the terminal, Enter pressed (the preamble put in front there, when owed). */
    typed: string[]
    deps: ConversationServiceDeps
    lane: Lane
    claudeDir: string
    cwd: string
}

/** A bot session 'bot' of «ops» in its home; `owed` — a new conversation (TerminalSession.botPreamble). */
async function chatSetup(options: { owed?: boolean; transcript?: Array<{ role: 'user' | 'assistant'; text: string }>; linked?: boolean; bots?: () => BotService; forkedAt?: number } = {}): Promise<ChatSetup> {
    const home = tempDir()
    const cwd = path.join(home, 'ops')
    fs.mkdirSync(cwd, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    if (options.transcript) writeTranscript(path.join(claudeDir, 'projects', claudeProjectSlug(cwd), `${CONVERSATION}.jsonl`), cwd, CONVERSATION, options.transcript)
    const it = lane(
        {
            cwd,
            cliCommand: 'claude',
            bot: 'ops',
            ...(options.owed !== false ? { botPreamble: true } : {}),
            ...(options.linked !== false && options.transcript ? { cliSessionId: CONVERSATION } : {})
        },
        options.bots
    )
    const info = (): ConversationSessionInfo => {
        const stored = it.stored()
        return {
            cwd,
            cliToolName: 'claude',
            cliCommand: 'claude',
            name: 'ops',
            bot: stored.bot,
            ...(stored.botPreamble ? { botPreamble: true } : {}),
            ...(stored.cliSessionId ? { cliSessionId: stored.cliSessionId } : {})
        }
    }
    const deps: ConversationServiceDeps = {
        session: (id) => (id === 'bot' ? info() : null),
        reader: new TranscriptReader({ claudeConfigDir: () => claudeDir, codexHome: () => path.join(home, 'codex') }),
        mirror: await mirrorShowing('bot', IDLE),
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: (id, value, allowed, agent, typeOptions) => it.api.typeForChat(id, value, allowed, agent, typeOptions),
        onChange: () => undefined,
        ...(options.forkedAt !== undefined ? { threadForkedAt: () => options.forkedAt! } : {})
    }
    const service = new ConversationService(deps)
    it.started.value = () => service.holdsPersonWords('bot')
    return { service, typed: it.submitted, deps, lane: it, claudeDir, cwd }
}

test.describe('T614 the preamble goes once per new conversation, on the first message typed', () => {
    test('the first message only; the mark goes once it is submitted', async () => {
        const { service, typed, lane: it } = await chatSetup()
        expect((await service.send('bot', 'what is on today?')).status).toBe('sent')
        expect((await service.send('bot', 'and tomorrow?')).status).toBe('sent')
        expect(typed).toEqual([withBotPreamble('ops', 'what is on today?'), 'and tomorrow?'])
        expect(it.stored().botPreamble).toBeUndefined()
    })

    test('a `/` command or `!` line goes as written; the next message has it', async () => {
        const { service, typed } = await chatSetup()
        await service.send('bot', '/model sonnet')
        await service.send('bot', '!ls')
        await service.send('bot', 'start')
        expect(typed).toEqual(['/model sonnet', '!ls', withBotPreamble('ops', 'start')])
    })

    test('refused before typing, or typed and not submitted: still owed — the next message carries it, once', async () => {
        const { lane: it } = await chatSetup()
        await expect(it.api.sendInput('bot', { text: 'go', submit: true, botPreamble: true, stillWanted: () => false })).rejects.toMatchObject({ code: 'superseded' })
        expect(it.stored().botPreamble).toBe(true)
        // refused after the preamble was put in front (the device lost access as it typed)
        await expect(it.api.typeForChat('bot', 'go', () => false, undefined, { botPreamble: true })).rejects.toMatchObject({ code: 'revoked' })
        expect(it.stored().botPreamble).toBe(true)
        expect(it.submitted).toEqual([])
        expect(await it.api.typeForChat('bot', 'go', undefined, undefined, { botPreamble: true })).toBe(true)
        expect(await it.api.typeForChat('bot', 'more', undefined, undefined, { botPreamble: true })).toBe(true)
        expect(it.submitted).toEqual([withBotPreamble('ops', 'go'), 'more'])
        expect(it.stored().botPreamble).toBeUndefined()

        const left = await chatSetup()
        left.lane.loseEnters.value = 99
        expect((await left.lane.api.sendInput('bot', { text: 'go', submit: true, botPreamble: true })).submitted).toBe(false)
        expect(left.lane.stored().botPreamble).toBe(true)
        left.lane.loseEnters.value = 0
        left.lane.clearBox()
        expect(await left.lane.api.typeForChat('bot', 'go', undefined, undefined, { botPreamble: true })).toBe(true)
        expect(left.lane.submitted).toEqual([withBotPreamble('ops', 'go')])
    })

    test('the session closed before the message was seen submitted: the stored mark stays, no session.json', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const chat = await chatSetup({ bots: () => h.bots })
        h.deps.sessions = () => atHome(h.root, (chat.lane.data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[])
        const stored = chat.lane.stored()
        stored.cliSessionId = CONVERSATION
        const typing = chat.lane.api.typeForChat('bot', 'go', undefined, undefined, { botPreamble: true })
        await new Promise((r) => setTimeout(r, 20))
        // what closing does: the conversation is noted in the home while the session is still stored, then it goes
        h.bots.noteSession(stored)
        ;(chat.lane.data.workspaces as Workspace[])[0].sessions = []
        await typing.catch(() => undefined)
        expect(stored.botPreamble).toBe(true)
        expect(fs.existsSync(path.join(h.root, 'ops', '.climanager', 'session.json'))).toBe(false)
    })

    test('the first message went from the terminal, then a wake: the wake carries no preamble, the mark goes, the conversation is kept', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const chat = await chatSetup({ bots: () => h.bots, transcript: [{ role: 'user', text: 'typed in the terminal' }, { role: 'assistant', text: 'ok' }] })
        h.deps.sessions = () => atHome(h.root, (chat.lane.data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[])
        expect(chat.lane.stored().botPreamble).toBe(true)
        await chat.lane.api.sendInput('bot', { text: 'look at the queue', submit: true, refuseDraft: true, botPreamble: true })
        expect(chat.typed).toEqual(['look at the queue'])
        expect(chat.lane.stored().botPreamble).toBeUndefined()
        expect(JSON.parse(fs.readFileSync(path.join(h.root, 'ops', '.climanager', 'session.json'), 'utf8'))).toMatchObject({ conversationId: CONVERSATION })
    })

    test('a bot session that is a reply thread: its first message has the brief, unless the preamble goes in its place', async () => {
        const thread = await chatSetup({ owed: false, forkedAt: 1 })
        await thread.service.send('bot', 'check the list')
        await thread.service.send('bot', 'and then')
        expect(thread.typed).toEqual([withThreadBrief('check the list'), 'and then'])

        const owing = await chatSetup({ forkedAt: 1 })
        await owing.service.send('bot', 'check the list')
        expect(owing.typed).toEqual([withBotPreamble('ops', 'check the list')])
    })

    test('too long with the preamble: refused with how much to cut, nothing typed, still owed', async () => {
        const { service, lane: it } = await chatSetup()
        const limit = 100_000
        const text = 'x'.repeat(limit - 10)
        const over = withBotPreamble('ops', text).length - limit
        await expect(it.api.sendInput('bot', { text, submit: true, botPreamble: true })).rejects.toMatchObject({ status: 413, code: 'too_long_with_preamble', message: botPreambleTooLong(over) })
        const sent = await service.send('bot', text)
        expect(sent).toMatchObject({ status: 'rejected', reason: 'too_large', message: "Too long with the bot's first-message note — shorten it by " + over + ' characters.' })
        expect(it.submitted).toEqual([])
        expect(it.stored().botPreamble).toBe(true)
        // the same text on a conversation that owes none goes
        delete it.stored().botPreamble
        expect((await service.send('bot', text)).status).toBe('sent')
        expect(it.submitted).toEqual([text])
    })

    test('not owed — a resumed session, or another session: never', async () => {
        const { service, typed } = await chatSetup({ owed: false })
        await service.send('bot', 'hello')
        expect(typed).toEqual(['hello'])
    })

    test('a wake and a Chat message at once into a new conversation: the preamble once, on the one typed first', async () => {
        for (const first of ['chat', 'wake'] as const) {
            const h = harness()
            createBotHome(h.root, { name: 'ops' })
            const chat = await chatSetup()
            h.deps.sessions = () => atHome(h.root, (chat.lane.data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[])
            h.deps.send = async (sessionId, text, client, caller, guard) => {
                const result = await chat.lane.api.sendInput(sessionId, { text, submit: true, client, refuseDraft: true, botPreamble: true, ...(guard.stillWanted ? { stillWanted: guard.stillWanted } : {}) })
                return result.submitted !== false
            }
            const fromChat = (): Promise<unknown> => chat.service.send('bot', 'what is on today?')
            const fromWake = (): Promise<unknown> => h.bots.wake('ops', 'look at the queue', 'api', { client: 't614' })
            if (first === 'chat') await Promise.all([fromChat(), fromWake()])
            else await Promise.all([fromWake(), fromChat()])
            expect(chat.typed, first).toHaveLength(2)
            expect(chat.typed.filter((line) => line.includes(botPreamble('ops'))), first).toHaveLength(1)
            expect(chat.typed[0].startsWith(`${botPreamble('ops')} `), first).toBe(true)
            const words = chat.typed.map((line) => line.replace(`${botPreamble('ops')} `, '')).sort()
            expect(words, first).toEqual(['look at the queue', 'what is on today?'])
            expect(chat.lane.stored().botPreamble, first).toBeUndefined()
        }
    })

    test('a wake\'s new session, a person\'s Chat message typed before the wake\'s line: the preamble goes on the person\'s', async () => {
        const chat = await chatSetup()
        // the session as a wake left it: made owing the preamble, its first line typed once the agent has started
        const wakeLine = (async () => {
            await new Promise((r) => setTimeout(r, 300))
            return chat.lane.api.sendInput('bot', { text: 'look at the queue', submit: true, refuseDraft: true, botPreamble: true })
        })()
        expect((await chat.service.send('bot', 'hello there')).status).toBe('sent')
        await wakeLine
        expect(chat.typed).toEqual([withBotPreamble('ops', 'hello there'), 'look at the queue'])
    })

    test('once the preamble went, the conversation is kept as the bot\'s last', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const chat = await chatSetup({ bots: () => h.bots })
        h.deps.sessions = () => atHome(h.root, (chat.lane.data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[])
        chat.lane.stored().cliSessionId = CONVERSATION
        const file = path.join(h.root, 'ops', '.climanager', 'session.json')
        h.bots.noteSession(chat.lane.stored())
        expect(fs.existsSync(file)).toBe(false)
        await chat.service.send('bot', 'first')
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ agent: 'claude', conversationId: CONVERSATION })
    })

    test('round 3: a `/` command after the first message went from the terminal: sent as written, the mark goes, the conversation is kept', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const chat = await chatSetup({ bots: () => h.bots, transcript: [{ role: 'user', text: 'typed in the terminal' }, { role: 'assistant', text: 'ok' }] })
        h.deps.sessions = () => atHome(h.root, (chat.lane.data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[])
        expect((await chat.service.send('bot', '/model sonnet')).status).toBe('sent')
        expect(chat.typed).toEqual(['/model sonnet'])
        expect(chat.lane.stored().botPreamble).toBeUndefined()
        expect(JSON.parse(fs.readFileSync(path.join(h.root, 'ops', '.climanager', 'session.json'), 'utf8'))).toMatchObject({ conversationId: CONVERSATION })
    })

    test('round 3: reading the conversation for the person\'s words tells an open Chat what it read', async () => {
        const chat = await chatSetup({ transcript: [] })
        const revisions: number[] = []
        chat.deps.onChange = (_id, revision) => void revisions.push(revision)
        chat.service.subscribe('bot')
        try {
            expect(chat.service.holdsPersonWords('bot')).toBe(false)
            const before = revisions.length
            const file = path.join(chat.claudeDir, 'projects', claudeProjectSlug(chat.cwd), `${CONVERSATION}.jsonl`)
            fs.appendFileSync(file, JSON.stringify({ type: 'user', uuid: 'u-new', parentUuid: null, timestamp: '2026-12-18T10:01:00.000Z', sessionId: CONVERSATION, cwd: chat.cwd, message: { role: 'user', content: 'typed in the terminal' } }) + '\n')
            expect(chat.service.holdsPersonWords('bot')).toBe(true)
            expect(revisions.length).toBeGreaterThan(before)
        } finally {
            chat.service.unsubscribe('bot')
        }
    })

    test('a conversation that already has the person\'s words (typed in the terminal) owes none, and the mark goes', async () => {
        const fresh = await chatSetup({ transcript: [] })
        await fresh.service.send('bot', 'first')
        expect(fresh.typed).toEqual([withBotPreamble('ops', 'first')])

        const typedInTerminal = await chatSetup({ transcript: [{ role: 'user', text: 'typed in the terminal' }, { role: 'assistant', text: 'ok' }] })
        await typedInTerminal.service.send('bot', 'next')
        expect(typedInTerminal.typed).toEqual(['next'])
        expect(typedInTerminal.lane.stored().botPreamble).toBeUndefined()
    })

    test('the Chat reads a bot\'s first message back without the preamble, marked; other turns are the same objects', async () => {
        const { service } = await chatSetup({ owed: false, transcript: [{ role: 'user', text: withBotPreamble('ops', 'what is on today?') }, { role: 'assistant', text: 'Two items.' }] })
        const snapshot = await service.getConversation('bot')
        const mine = snapshot.turns.find((turn) => turn.role === 'user')!
        expect(mine.botPreamble).toBe(botPreamble('ops'))
        expect(mine.parts).toEqual([{ kind: 'text', text: 'what is on today?' }])
        expect(JSON.stringify(snapshot.turns.map((turn) => turn.parts))).not.toContain(botPreamble('ops'))

        const turns: ConversationTurn[] = [
            { role: 'user', ts: '1', parts: [{ kind: 'text', text: withBotPreamble('ops', 'a') }] },
            { role: 'user', ts: '2', parts: [{ kind: 'text', text: withBotPreamble('other', 'b') }] },
            { role: 'user', ts: '3', parts: [{ kind: 'text', text: withThreadBrief('c') }] }
        ] as ConversationTurn[]
        const shown = stripBotPreamble(turns, 'ops')
        expect(shown[0].botPreamble).toBe(botPreamble('ops'))
        expect(shown[1]).toBe(turns[1])
        expect(shown[2]).toBe(turns[2])
        const none = turns.slice(1)
        expect(stripBotPreamble(none, 'ops')).toBe(none)
    })
})

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/', ...extra } as TerminalSession)

test.describe('T614 ⌘[ ] in the Bots section', () => {
    test('a row a step in the section\'s order; an asleep bot is skipped; a home\'s other session is no step', () => {
        const bots = sidebarBots(['zeta', 'alpha', 'mid'].map((name) => ({ name, home: `/b/${name}` })), [])
        const workspaces = [
            { id: 'z', name: 'z', path: '/b/zeta', createdAt: 1, sessions: [session('z-own', { bot: 'zeta' }), session('z-plain')] },
            { id: 'a', name: 'a', path: '/b/alpha', createdAt: 1, sessions: [session('a-own', { bot: 'alpha' })] },
            { id: 'm', name: 'm', path: '/b/mid', createdAt: 1, sessions: [] }
        ] as Workspace[]
        expect(botRowOfSession('z-own', bots, workspaces)?.map((e) => e.session.id)).toEqual(['a-own', 'z-own'])
        expect(botRowOfSession('z-plain', bots, workspaces)).toBeNull()
    })

    test('⌘⇧[ ]: a bot\'s home is its own session alone (found among every session), a sleeping bot\'s home and a home\'s worktree are no step', () => {
        const bots = [{ name: 'zeta', home: '/b/zeta' }, { name: 'mid', home: '/b/mid' }]
        const listed = [
            { id: 'p', name: 'p', path: '/p', createdAt: 1, sessions: [session('p-1')] },
            { id: 'z', name: 'z', path: '/b/zeta', createdAt: 1, sessions: [session('z-plain')] },
            { id: 'z-wt', name: 'z-wt', path: '/b/zeta-wt', parentWorkspaceId: 'z', createdAt: 1, sessions: [session('z-wt-1')] },
            { id: 'm', name: 'm', path: '/b/mid', createdAt: 1, sessions: [session('m-plain')] }
        ] as Workspace[]
        // the bot's session is a reply thread: out of the listed sessions, there among all of them
        const all = listed.map((w) => (w.id === 'z' ? { ...w, sessions: [session('z-plain'), session('z-own', { bot: 'zeta' })] } : w))
        const steps = withBotHomesAsRows(listed, bots, all)
        expect(steps.map((w) => [w.id, w.sessions.map((x) => x.id)])).toEqual([['p', ['p-1']], ['z', ['z-own']]])
        expect(withBotHomesAsRows(listed, [], all)).toEqual(listed)
        // an old session marked for the bot outside its home stays its own workspace's: not doubled, the home no step
        const outside = listed.map((w) => (w.id === 'p' ? { ...w, sessions: [session('p-1'), session('p-old', { bot: 'zeta' })] } : w))
        expect(withBotHomesAsRows(outside, bots, outside).map((w) => [w.id, w.sessions.map((x) => x.id)])).toEqual([['p', ['p-1', 'p-old']]])
        expect(botRowOfSession('p-old', bots, outside)).toBeNull()
    })
})
