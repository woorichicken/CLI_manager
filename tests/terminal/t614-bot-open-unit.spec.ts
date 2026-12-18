import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BotService, type BotOpenInput, type BotServiceDeps, type BotSessionInfo } from '../../src/main/BotService'
import { createBotHome, writeBotSession } from '../../src/main/botHomes'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { ConversationService, type ConversationServiceDeps, type ConversationSessionInfo } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import { stripBotPreamble } from '../../src/main/botPreamble'
import { botPreamble, withBotPreamble } from '../../src/shared/bots'
import { withThreadBrief } from '../../src/main/threadBrief'
import type { ConversationTurn } from '../../src/shared/conversation'
import { botRowOfSession, sidebarBots } from '../../src/renderer/src/utils/bots'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T614 — a bot is one row you talk to (PR 7, 2026-12-18 「봇 = 한 줄 대화」), without Electron.
 *
 *  - `BotService.open`: the bot's live session as it is; else a session in its home that types nothing — resuming its
 *    last conversation, or a new one (bot.json's command) marked to owe the preamble. Two opens at once, or an open
 *    and a wake, make one session; the wake's line goes into it (with the preamble the open left owed).
 *  - The preamble the Chat owes: on the first message only; not on a `/` command or `!` line (the next message has
 *    it); a send refused before typing, or typed but not submitted, leaves it owed; never on a resumed session or one a
 *    wake opened (its first message had it); after a restart from the stored mark; gone once the conversation has the
 *    person's words. The Chat reads the turn back without it, marked.
 *  - One bot, one session: a bot name for a session is refused (409 bot_sessions_open_from_the_bot), null clears;
 *    MCP `bot_open` and `set_session_bot` the same.
 *  - ⌘[ ] in the Folders view walks the Bots section a row a step, asleep bots skipped.
 *
 * Fails on the code before this change (6daadd22): `BotService.open`, `stripBotPreamble` and the refusal do not exist.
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

function harness(): Harness {
    const root = tempDir()
    const sessions: BotSessionInfo[] = []
    const opened: BotOpenInput[] = []
    const sent: Array<{ sessionId: string; text: string }> = []
    const exited = new Set<string>()
    const openStarted = { value: true }
    const deps: BotServiceDeps = {
        root: () => root,
        sessions: () => sessions,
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
        clearPreamble: (sessionId) => {
            const session = sessions.find((s) => s.id === sessionId)
            if (session) delete session.botPreamble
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

    test('a session whose shell has exited is closed and a new one opened', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'dead', bot: 'ops' })
        h.exited.add('dead')
        expect(await h.bots.open('ops', { client: 't614' })).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(h.sessions.map((s) => s.id)).toEqual(['s-open-1'])
    })

    test('a terminal that never started is 409 not_started', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.openStarted.value = false
        await expect(h.bots.open('ops', { client: 't614' })).rejects.toMatchObject({ status: 409, code: 'not_started' })
        await expect(h.bots.open('ghost', { client: 't614' })).rejects.toMatchObject({ status: 404, code: 'bot_not_found' })
        await expect(h.bots.open('Bad Name', { client: 't614' })).rejects.toMatchObject({ status: 400 })
    })

    test('two opens at once make one session; the second is given it live', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const [a, b] = await Promise.all([h.bots.open('ops', { client: 't614' }), h.bots.open('ops', { client: 't614' })])
        expect(a).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(b).toEqual({ sessionId: 's-open-1', status: 'live' })
        expect(h.opened).toHaveLength(1)
    })

    test('an open and a wake at once make one session; the wake\'s line goes into it with the preamble the open left owed', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const [opened, woke] = await Promise.all([h.bots.open('ops', { client: 't614' }), h.bots.wake('ops', 'look at the queue', 'api', { client: 't614' })])
        expect(opened).toEqual({ sessionId: 's-open-1', status: 'opened' })
        expect(woke).toMatchObject({ status: 'typed', sessionId: 's-open-1', promptSent: true })
        expect(h.opened).toHaveLength(1)
        expect(h.sent).toEqual([{ sessionId: 's-open-1', text: withBotPreamble('ops', 'look at the queue') }])
        expect(h.sessions[0].botPreamble).toBeUndefined()
        // the next wake types the line alone
        await h.bots.wake('ops', 'and the docs', 'api', { client: 't614' })
        expect(h.sent.at(-1)).toEqual({ sessionId: 's-open-1', text: 'and the docs' })
    })

    test('a wake that opens a new conversation puts the preamble in its first message and owes none after', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        await h.bots.wake('ops', 'hi', 'api', { client: 't614' })
        expect(h.opened[0]).toMatchObject({ prompt: withBotPreamble('ops', 'hi') })
        expect(h.opened[0].preamble).toBeUndefined()
        expect(h.sessions[0].botPreamble).toBeUndefined()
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
        h.deps.sessions = () => ((data.workspaces as Workspace[]).flatMap((w) => w.sessions) as BotSessionInfo[]).concat(h.sessions)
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

interface ChatSetup {
    service: ConversationService
    typed: string[]
    deps: ConversationServiceDeps
    info: ConversationSessionInfo
}

/** A bot session 'bot' of «ops» in its home; `owed` — opened by its row on a new conversation. */
async function chatSetup(options: { owed?: boolean; transcript?: Array<{ role: 'user' | 'assistant'; text: string }>; linked?: boolean } = {}): Promise<ChatSetup> {
    const home = tempDir()
    const cwd = path.join(home, 'ops')
    fs.mkdirSync(cwd, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    if (options.transcript) writeTranscript(path.join(claudeDir, 'projects', claudeProjectSlug(cwd), `${CONVERSATION}.jsonl`), cwd, CONVERSATION, options.transcript)
    const info: ConversationSessionInfo = {
        cwd,
        cliToolName: 'claude',
        cliCommand: 'claude',
        name: 'ops',
        bot: 'ops',
        ...(options.owed !== false ? { botPreamble: true } : {}),
        ...(options.linked !== false && options.transcript ? { cliSessionId: CONVERSATION } : {})
    }
    const typed: string[] = []
    const deps: ConversationServiceDeps = {
        session: (id) => (id === 'bot' ? info : null),
        reader: new TranscriptReader({ claudeConfigDir: () => claudeDir, codexHome: () => path.join(home, 'codex') }),
        mirror: await mirrorShowing('bot', IDLE),
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, value) => (typed.push(value), true),
        onChange: () => undefined,
        clearBotPreamble: () => {
            delete info.botPreamble
        }
    }
    return { service: new ConversationService(deps), typed, deps, info }
}

test.describe('T614 the preamble a bot session owes its first Chat message', () => {
    test('the first message only; the mark goes once it is submitted', async () => {
        const { service, typed, info } = await chatSetup()
        expect((await service.send('bot', 'what is on today?')).status).toBe('sent')
        expect((await service.send('bot', 'and tomorrow?')).status).toBe('sent')
        expect(typed).toEqual([withBotPreamble('ops', 'what is on today?'), 'and tomorrow?'])
        expect(info.botPreamble).toBeUndefined()
    })

    test('a `/` command or `!` line goes as written; the next message has it', async () => {
        const { service, typed } = await chatSetup()
        await service.send('bot', '/model sonnet')
        await service.send('bot', '!ls')
        await service.send('bot', 'start')
        expect(typed).toEqual(['/model sonnet', '!ls', withBotPreamble('ops', 'start')])
    })

    test('refused before typing, or typed and not submitted: still owed', async () => {
        const refused = await chatSetup()
        let refuse = true
        refused.deps.type = async (_id, value) => {
            if (refuse) {
                refuse = false
                throw Object.assign(new Error('A question is on screen.'), { code: 'awaiting_input', status: 409 })
            }
            refused.typed.push(value)
            return true
        }
        expect((await refused.service.send('bot', 'go')).status).toBe('rejected')
        expect(refused.info.botPreamble).toBe(true)
        expect((await refused.service.send('bot', 'go')).status).toBe('sent')
        expect(refused.typed).toEqual([withBotPreamble('ops', 'go')])

        const left = await chatSetup()
        let leave = true
        left.deps.type = async (_id, value) => {
            left.typed.push(value)
            if (leave) {
                leave = false
                return false
            }
            return true
        }
        expect((await left.service.send('bot', 'go')).status).toBe('rejected')
        expect(left.info.botPreamble).toBe(true)
        await left.service.send('bot', 'go')
        expect(left.typed).toEqual([withBotPreamble('ops', 'go'), withBotPreamble('ops', 'go')])
    })

    test('not owed — a resumed session, one a wake opened, or another session: never', async () => {
        const { service, typed } = await chatSetup({ owed: false })
        await service.send('bot', 'hello')
        expect(typed).toEqual(['hello'])
    })

    test('after a restart: the stored mark still owes it; a conversation that has the person\'s words does not, and the mark goes', async () => {
        const fresh = await chatSetup({ transcript: [] })
        await fresh.service.send('bot', 'first')
        expect(fresh.typed).toEqual([withBotPreamble('ops', 'first')])

        const typedInTerminal = await chatSetup({ transcript: [{ role: 'user', text: 'typed in the terminal' }, { role: 'assistant', text: 'ok' }] })
        await typedInTerminal.service.send('bot', 'next')
        expect(typedInTerminal.typed).toEqual(['next'])
        expect(typedInTerminal.info.botPreamble).toBeUndefined()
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
})
