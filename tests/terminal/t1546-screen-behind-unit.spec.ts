import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import type { ControlApiDeps, ControlApiService as Service } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { AgentStarts, type AgentStartDeps } from '../../src/main/firstPrompt'
import { FinishedSessions } from '../../src/main/FinishedSessions'
import { BotService, type BotServiceDeps } from '../../src/main/BotService'
import { sendShellLine, type ShellLineDeps } from '../../src/main/shellLine'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { heldWords } from '../../src/renderer/src/components/ChatView/QueuedMessages'
import { ANSWER_CUT_SHORT, ANSWER_REFUSED, CHAT_REFUSED, INPUT_REFUSED } from './fixtures/screen-behind-words'
import { watchStartupPrompts } from '../../src/renderer/src/utils/startupPrompts'

/**
 * T1546 (unit) — what the app types is decided by its copy of the terminal's screen. A copy that does not follow the terminal
 * any more decides nothing: no key goes, and each way in says why and where to look. The copy stands still here because its
 * parser never answers; the real terminal goes on meanwhile.
 */

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
/* eslint-disable @typescript-eslint/no-require-imports */
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
const { ControlApiService } = require('../../src/main/ControlApiService') as typeof import('../../src/main/ControlApiService')
/* eslint-enable @typescript-eslint/no-require-imports */
moduleWithLoad._load = realLoad

const ID = 's1'
const COLS = 100
const ROWS = 30
const RULE = '─'.repeat(60)
const box = (typed = ''): string[] => ['⏺ done', '', RULE, `❯ ${typed}`, RULE, '  ? for shortcuts']
const question = (command: string): string[] => ['⏺ work', '', RULE, ' Bash command', '', `   ${command}`, `   Run ${command}`, '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend']
const WORKING = ['✻ Reading… (8s · esc to interrupt)', '', RULE, '❯ ', RULE, '  ? for shortcuts']

type Stop = 'before' | 'after the words' | 'after an arrow' | 'after Enter' | 'never'

/** A real TerminalManager and mirror over a stand-in pty. `follow(false)`: the mirror takes output and never shows it. */
async function harness({ shown = box(), agent = 'claude' as string | undefined, stop = 'never' as Stop, session = {} as Record<string, unknown>, deps = {} as Record<string, unknown> } = {}) {
    const manager = new TerminalManager()
    const mirror = new TerminalMirror(manager)
    const inside = manager as unknown as { terminals: Map<string, unknown>; sizes: Map<string, { cols: number; rows: number }> }
    const keys: string[] = []
    const term = () => (mirror as unknown as { mirrors: Map<string, { term: { write(data: string, done?: () => void): void } }> }).mirrors.get(ID)!.term
    let parse: ((data: string, done?: () => void) => void) | null = null
    const show = (rows: string[]): void => void manager.events.emit('output', ID, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    const follow = (on: boolean): void => {
        if (on && parse) term().write = parse
        if (!on) {
            parse = term().write.bind(term())
            term().write = () => undefined
        }
    }
    const pty = {
        owner: 'app', writable: true, attached: true, pid: 1,
        write: (data: string): void => {
            keys.push(data)
            const enter = data === '\r'
            const typed = !enter && !data.startsWith('\x1b')
            if ((typed && stop === 'after the words') || (enter && stop === 'after Enter') || (data.startsWith('\x1b') && stop === 'after an arrow')) follow(false)
            show(enter ? box() : typed ? box(data) : shown)
        }
    }
    inside.terminals.set(ID, pty)
    inside.sizes.set(ID, { cols: COLS, rows: ROWS })
    manager.events.emit('created', ID, COLS, ROWS)
    show(shown)
    await mirror.flush(ID)
    Object.assign(manager, { foregroundBotProcess: async () => '42:10', foregroundProgram: async () => 'claude', hasChildProcess: async () => true })
    const workspaces = [{ id: 'w', path: '/w', sessions: [{ id: ID, name: 'one', ...(agent ? { cliToolName: agent } : {}), ...session }] }]
    const closed: string[] = []
    const api = new ControlApiService({
        store: { get: () => workspaces, set: () => undefined }, terminals: manager, mirror, hookStatus: () => null, broadcast: () => undefined,
        relations: { forget: () => undefined, inherit: () => 0 }, onSessionForgotten: (id: string) => void closed.push(id), ...deps
    } as unknown as ControlApiDeps) as Service
    const chat = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: agent }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true, awaitsNewShell: () => false, attachedPty: (id) => manager.attachedPty(id),
        writeInput: (id, data) => manager.writeInput(id, data, 'control'),
        type: (id, text, allowed, kind, options) => api.typeForChat(id, text, allowed, kind, options),
        onChange: () => undefined, agentProcess: async () => '42'
    })
    if (stop === 'before') {
        follow(false)
        show(['the terminal went on'])
    }
    return { api, chat, mirror, manager, keys, show, follow, pty, closed }
}
type Harness = Awaited<ReturnType<typeof harness>>
const refused = (promise: Promise<unknown>): Promise<{ status?: number; code?: string; written?: unknown; message?: string } | 'went'> =>
    promise.then(() => 'went' as const, (error: { status?: number; code?: string; message?: string; details?: { written?: unknown } }) => ({ status: error.status, code: error.code, written: error.details?.written, message: error.message }))
const card = async ({ chat }: Harness, optionIndex = 0) => {
    const { prompt } = await chat.getConversation(ID)
    return chat.answerPrompt(ID, { signature: prompt!.signature, optionIndex })
}
const loopRun = ({ api }: Harness) => api.typeIntoLoop(ID, 'loop words', 'claude')

test.describe('T1546 the copy of the screen', () => {
    test('caught up: true, and nothing is said of it', async () => {
        const { mirror, show } = await harness()
        for (let i = 0; i < 50; i++) show([`line ${i}`])
        expect(mirror.isBehind(ID)).toBe(true)
        expect(await mirror.flush(ID)).toBe(true)
        expect([mirror.isBehind(ID), mirror.isPartial(ID)]).toEqual([false, false])
    })

    test('no copy of a session: true, as before', async () => {
        const { mirror } = await harness()
        expect(await mirror.flush('not-here')).toBe(true)
        expect([mirror.isBehind('not-here'), mirror.isPartial('not-here')]).toEqual([false, false])
    })

    test('it stopped following: false, the next one without a wait, until it follows again', async () => {
        const { mirror, show, follow } = await harness()
        follow(false)
        show(['more'])
        expect(await mirror.flush(ID)).toBe(false)
        expect([mirror.isBehind(ID), mirror.isPartial(ID)]).toEqual([true, true])
        const from = Date.now()
        expect(await mirror.flush(ID)).toBe(false)
        expect(Date.now() - from).toBeLessThan(200)
        follow(true)
        ;(mirror as unknown as { mirrors: Map<string, { parsedCount: number; outputCount: number }> }).mirrors.get(ID)!.parsedCount++
        expect(await mirror.flush(ID)).toBe(true)
        expect([mirror.isBehind(ID), mirror.isPartial(ID)]).toEqual([false, false])
    })

    test('a process that was blocked is not a copy that stopped', async () => {
        const { mirror, show } = await harness()
        for (let i = 0; i < 20; i++) show(Array.from({ length: 25 }, (_, n) => `row ${i} ${n}`))
        const caughtUp = mirror.flush(ID)
        for (const until = Date.now() + 1_300; Date.now() < until;);
        expect(await caughtUp).toBe(true)
    })

    test('a slow copy that moves is waited for', async () => {
        const { mirror, show } = await harness()
        const term = (mirror as unknown as { mirrors: Map<string, { term: { write(data: string, done?: () => void): void } }> }).mirrors.get(ID)!.term
        const parse = term.write.bind(term)
        let queued = Promise.resolve()
        term.write = (data, done) => {
            queued = queued.then(() => new Promise((resolve) => setTimeout(resolve, 400))).then(() => parse(data, done))
        }
        for (let i = 0; i < 4; i++) show([`slow ${i}`])
        expect(await mirror.flush(ID)).toBe(true)
        expect(mirror.screen(ID)[0]).toBe('slow 3')
    })

    test('its host takes keys again but has not sent the screen yet: false, then true once it came', async () => {
        const { mirror, pty } = await harness()
        Object.assign(pty, { owner: 'daemon', attached: false })
        setTimeout(() => { pty.attached = true }, 200)
        expect(await mirror.flush(ID)).toBe(true)
        pty.attached = false
        expect(await mirror.flush(ID)).toBe(false)
        expect(mirror.isPartial(ID)).toBe(true)
        const from = Date.now()
        expect(await mirror.flush(ID)).toBe(false)
        expect(Date.now() - from).toBeLessThan(200)
    })

    // the copy is taken over before the host's answer counts as arrived, and a resting agent prints nothing after it
    for (const first of ['the screen', 'the end of the wait'] as const) {
        test(`its host sends the screen again, ${first} comes first: followed from then on, without any output`, async () => {
            const { mirror, pty } = await harness()
            Object.assign(pty, { owner: 'daemon', attached: false })
            const waited = mirror.flush(ID)
            await mirror.adopt(ID, { cols: COLS, rows: ROWS }, box().join('\r\n'))
            if (first === 'the screen') pty.attached = true
            expect(await waited).toBe(first === 'the screen')
            pty.attached = true
            expect(await mirror.flush(ID)).toBe(true)
            expect([mirror.isBehind(ID), mirror.isPartial(ID)]).toEqual([false, false])
        })
    }
})

const QUIET = { quietMs: 0 }
/** Every way in: what it answers and what went to the terminal, the copy behind and not. */
const WAYS: { what: string; shown?: string[]; act: (h: Harness) => Promise<unknown>; behind: unknown; typed: string[] }[] = [
    { what: 'an answer on the card', shown: question('make one'), act: (h) => card(h), behind: { status: 'rejected', reason: 'not_answerable', message: expect.stringContaining('Open the Terminal') }, typed: ['\r'] },
    { what: 'another option on the card', shown: question('make one'), act: (h) => card(h, 1).then((r) => (r.status === 'rejected' && r.reason === 'prompt_changed' ? 'moved' : r)), behind: { status: 'rejected', reason: 'not_answerable', message: expect.any(String) }, typed: ['\x1b[B'] },
    { what: 'a Chat message', act: ({ chat }) => chat.send(ID, 'chat words'), behind: { status: 'rejected', reason: 'no_input_line', message: expect.stringContaining('your message stays here') }, typed: ['chat words', '\r'] },
    { what: 'a Chat message, the old screen says a turn runs', shown: WORKING, act: ({ chat }) => chat.send(ID, 'chat words'), behind: { status: 'rejected', reason: 'no_input_line', message: expect.any(String) }, typed: [] },
    { what: 'clear the input line and send', shown: box('a draft'), act: ({ chat }) => chat.send(ID, 'chat words', undefined, { clearDraft: 'a draft' }), behind: { status: 'rejected', reason: 'no_input_line', message: expect.any(String) }, typed: ['\x0b', '\x15', 'chat words', '\r'] },
    { what: 'Stop', shown: WORKING, act: ({ chat }) => chat.interrupt(ID), behind: { status: 'rejected', reason: 'not_stopped', message: expect.stringContaining('press Esc there') }, typed: ['\x1b'] },
    { what: 'a draft from the Chat to the terminal', act: ({ chat }) => chat.placeDraftInTerminal(ID, 'draft words'), behind: { status: 'refused', reason: 'screen_behind' }, typed: ['draft words'] },
    { what: 'a draft from the terminal to the Chat', shown: box('a draft'), act: ({ chat }) => chat.takeTerminalDraft(ID), behind: { status: 'left', reason: 'screen_behind' }, typed: ['\x0b', '\x15'] },
    { what: 'a session notice', act: ({ chat }) => chat.deliverNotice(ID, 'notice words', QUIET.quietMs), behind: { status: 'waiting', reason: 'screen_behind' }, typed: ['notice words', '\r'] },
    { what: 'text through the API', act: ({ api }) => refused(api.sendInput(ID, { text: 'api words' })), behind: { status: 409, code: 'screen_behind', written: false, message: expect.not.stringContaining('force') }, typed: ['api words', '\r'] },
    { what: 'keys through the API', act: ({ api }) => refused(api.sendInput(ID, { keys: ['down', 'enter'] })), behind: { status: 409, code: 'screen_behind', written: false, message: expect.any(String) }, typed: ['\x1b[B', '\r'] },
    { what: "an Autocron or Loop prompt", act: loopRun, behind: 'behind', typed: ['loop words', '\r'] }
]

for (const { what, shown, act, behind, typed } of WAYS) {
    test(`T1546 ${what}: no key by a copy that is behind`, async () => {
        const h = await harness({ shown })
        if (what.includes('card')) {
            // the card was drawn while the copy still followed
            const { prompt } = await h.chat.getConversation(ID)
            h.follow(false)
            h.show(question('make another'))
            expect(await h.chat.answerPrompt(ID, { signature: prompt!.signature, optionIndex: what.startsWith('another') ? 1 : 0 })).toEqual(behind)
        } else {
            h.follow(false)
            h.show(question('make another'))
            expect(await act(h)).toEqual(behind)
        }
        expect(h.keys).toEqual([])
    })
    test(`T1546 ${what}: as before while it follows`, async () => {
        const h = await harness({ shown })
        const answer = await act(h)
        expect(answer).not.toEqual(behind)
        expect(h.keys).toEqual(typed)
    })
}

test.describe('T1546 the copy stops on the way', () => {
    test('after the words: Enter is not pressed, and it says that the words are there (a notice: that it is not known)', async () => {
        const text = await harness({ stop: 'after the words' })
        expect(await refused(text.api.sendInput(ID, { text: 'api words' }))).toMatchObject({ code: 'screen_behind', written: true })
        expect(text.keys).toEqual(['api words'])
        const chat = await harness({ stop: 'after the words' })
        expect(await chat.chat.send(ID, 'chat words')).toMatchObject({ status: 'rejected', reason: 'not_submitted' })
        expect(chat.keys).toEqual(['chat words'])
        const notice = await harness({ stop: 'after the words' })
        expect(await notice.chat.deliverNotice(ID, 'notice words', 0)).toEqual({ status: 'unknown' })
        expect(notice.keys).toEqual(['notice words'])
        const loop = await harness({ stop: 'after the words' })
        expect(await loopRun(loop)).toBe('stuck')
        expect(loop.keys).toEqual(['loop words'])
    })

    test('after Enter: not known, and Enter is not pressed again', async () => {
        const text = await harness({ stop: 'after Enter' })
        expect(await refused(text.api.sendInput(ID, { text: 'api words' }))).toMatchObject({ code: 'outcome_unknown', written: true })
        const chat = await harness({ stop: 'after Enter' })
        expect(await chat.chat.send(ID, 'chat words')).toEqual({ status: 'sent', notice: expect.stringContaining('not known') })
        const loop = await harness({ stop: 'after Enter' })
        expect(await loopRun(loop)).toBe('unknown')
        expect([text.keys, chat.keys, loop.keys].map((keys) => keys.filter((key) => key === '\r').length)).toEqual([1, 1, 1])
    })

    test('between two keys: the second is not pressed', async () => {
        const h = await harness({ stop: 'after Enter' })
        expect(await refused(h.api.sendInput(ID, { keys: ['enter', 'down'] }))).toMatchObject({ code: 'screen_behind', written: true })
        expect(h.keys).toEqual(['\r'])
    })
})

test.describe('T1546 the copy stops while the program in front is looked at', () => {
    /** `ps` answers after `wait` ms, and on its `at`th look the terminal goes on without the copy. */
    const slowly = async (at: number, options: Parameters<typeof harness>[0] = {}) => {
        const h = await harness(options)
        let looks = 0
        const look = async <T>(answer: T): Promise<T> => {
            await new Promise((resolve) => setTimeout(resolve, 5))
            if (++looks === at) {
                h.follow(false)
                h.show(question('make another'))
            }
            return answer
        }
        Object.assign(h.manager, { foregroundBotProcess: () => look('42:10') })
        return h
    }
    const NOTHING = { code: 'screen_behind', written: false }

    test('a text that needs its agent in front', async () => {
        const h = await slowly(1)
        expect(await refused(h.api.sendInput(ID, { text: 'api words', requireForeground: true }))).toMatchObject(NOTHING)
        expect(h.keys).toEqual([])
        const enter = await slowly(2)
        expect(await refused(enter.api.sendInput(ID, { text: 'api words', requireForeground: true }))).toMatchObject({ code: 'screen_behind', written: true })
        expect(enter.keys).toEqual(['api words'])
    })

    test('a key that needs an agent in front', async () => {
        const h = await slowly(1)
        expect(await refused(h.api.sendInput(ID, { keys: ['enter'], requireForeground: 'not-shell' }))).toMatchObject(NOTHING)
        expect(h.keys).toEqual([])
    })

    test("a Loop's or Autocron's prompt, before its words and before its Enter", async () => {
        const words = await slowly(1)
        expect(await loopRun(words)).toBe('behind')
        expect(words.keys).toEqual([])
        const enter = await slowly(2)
        expect(await loopRun(enter)).toBe('stuck')
        expect(enter.keys).toEqual(['loop words'])
    })

    test('the first Enter was lost: before it is pressed again, and then it is not known, never «not sent»', async () => {
        const h = await slowly(3)
        h.pty.write = (data) => {
            h.keys.push(data)
            h.show(box('the words'))
        }
        expect(await refused(h.api.sendInput(ID, { text: 'the words', requireForeground: true }))).toMatchObject({ code: 'outcome_unknown', written: true })
        expect(h.keys).toEqual(['the words', '\r'])
    })

    test('a draft from the Chat', async () => {
        const h = await harness()
        const service = h.chat as unknown as { deps: { agentProcess(id: string): Promise<string> } }
        service.deps.agentProcess = async () => {
            h.follow(false)
            h.show(question('make another'))
            return '42'
        }
        expect(await h.chat.placeDraftInTerminal(ID, 'draft words')).toEqual({ status: 'refused', reason: 'screen_behind' })
        expect(h.keys).toEqual([])
    })

    test('output that goes on, and a copy that follows it: typed', async () => {
        const h = await harness()
        Object.assign(h.manager, { foregroundBotProcess: async () => { h.show(box()); return '42:10' } })
        await h.api.sendInput(ID, { text: 'api words', requireForeground: true })
        expect(h.keys).toEqual(['api words', '\r'])
    })
})

test.describe('T1546 an answer of several keys on the card', () => {
    const PART = { status: 'rejected', reason: 'not_answerable', message: ANSWER_CUT_SHORT }
    const NONE = { status: 'rejected', reason: 'not_answerable', message: ANSWER_REFUSED }
    const several = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.348-ask-multi.txt'), 'utf-8').split('\n').slice(3)
    const typed = ['⏺ work', '', RULE, ' ☐ Colour', '', 'Which colour?', '', '  1. Red', '❯ 2. Type something.', '  3. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel']
    const answer = async (shown: string[], value: { optionIndices: number[] } | { customText: string } | { optionIndex: number }, stop: Stop, follows = true) => {
        const h = await harness({ shown, stop })
        const { prompt } = await h.chat.getConversation(ID)
        if (!follows) {
            h.follow(false)
            h.show(question('make another'))
        }
        return { answer: await h.chat.answerPrompt(ID, { signature: prompt!.signature, ...value } as never), keys: h.keys }
    }

    test('several ticked: the copy stops after the first tick, and none of the other keys goes', async () => {
        const all = await answer(several, { optionIndices: [0, 1, 2] }, 'never')
        expect(all.answer).toEqual({ status: 'answered' })
        expect(all.keys.filter((key) => key === '\r')).toHaveLength(4)
        expect(await answer(several, { optionIndices: [0, 1, 2] }, 'after Enter')).toEqual({ answer: PART, keys: ['\r'] })
    })

    test('typed: the copy stops after the words, and Enter is not pressed', async () => {
        expect(await answer(typed, { customText: 'green' }, 'never')).toEqual({ answer: { status: 'answered' }, keys: ['green', '\r'] })
        expect(await answer(typed, { customText: 'green' }, 'after the words')).toEqual({ answer: PART, keys: ['green'] })
    })

    test('an arrow, and the copy stops: said as a part too', async () => {
        expect(await answer(typed, { optionIndex: 0 }, 'after an arrow')).toEqual({ answer: PART, keys: ['\x1b[A'] })
    })

    test('no key went: said in other words', async () => {
        expect(await answer(several, { optionIndices: [0, 1, 2] }, 'never', false)).toEqual({ answer: NONE, keys: [] })
    })
})

test("T1546 Stop's second Esc: the copy stops after the first, and it is not said to have stopped", async () => {
    const h = await harness({ agent: 'opencode', shown: ['  ┃', '  ┃  Build · Big Pickle', '  ╹▀▀▀▀', '   ⬝⬝⬝⬝⬝⬝■■  esc interrupt                                  ctrl+p commands'], stop: 'after an arrow' })
    expect(await h.chat.interrupt(ID)).toEqual({ status: 'rejected', reason: 'not_stopped', message: expect.stringContaining('Esc was pressed once') })
    expect(h.keys).toEqual(['\x1b'])
})

test.describe('T1546 a background session, as Autocron asks of it (the lines of index.ts)', () => {
    type State = { kind: string; since?: number; question?: string }
    const stateOf = (mirror: unknown): State => {
        const source = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf-8')
        const from = source.indexOf('state: (sessionId) => {\n            if (!terminalMirror.has(sessionId))')
        const to = source.indexOf('\n        },\n        discard:', from)
        expect(from).toBeGreaterThan(0)
        const state = new Function('terminalMirror', 'screenBackground', 'conversationService', 'UNREAD_SCREEN_ASK_MS', `return ({ ${source.slice(from, to)}\n} }).state`) as (...given: unknown[]) => (id: string) => State
        return state(mirror, () => null, { isTyping: () => false }, 10_000)(ID)
    }
    /** The mirror keeps the clock it was made with. */
    const later = async <T>({ mirror }: Harness, ms: number, look: () => T | Promise<T>): Promise<T> => {
        const now = Date.now
        const clock = mirror as unknown as { now: () => number }
        Date.now = clock.now = () => now() + ms
        try {
            return await look()
        } finally {
            Date.now = clock.now = now
        }
    }

    test('it prints and the copy stands still on a resting screen: it works, for as long as it prints', async () => {
        const h = await harness({ stop: 'before' })
        expect(stateOf(h.mirror)).toEqual({ kind: 'working' })
        await later(h, 20 * 60_000, () => {
            h.show(['still at work'])
            expect(stateOf(h.mirror)).toEqual({ kind: 'working' })
        })
    })

    test('it printed nothing for ten seconds: asked about once, never called at rest', async () => {
        const h = await harness({ stop: 'before' })
        expect((await later(h, 11_000, () => stateOf(h.mirror))).kind).toBe('question')
    })

    test('its host owes the screen: a moment is no question, ten seconds are', async () => {
        const h = await harness()
        await later(h, 60_000, () => {
            Object.assign(h.pty, { owner: 'daemon', attached: false })
            expect(stateOf(h.mirror)).toEqual({ kind: 'working' })
        })
        expect((await later(h, 71_000, () => stateOf(h.mirror))).kind).toBe('question')
        h.pty.attached = true
        expect(stateOf(h.mirror).kind).toBe('idle')
    })

    test('followed: read from its screen, as before', async () => {
        expect(stateOf((await harness()).mirror).kind).toBe('idle')
        expect(stateOf((await harness({ shown: WORKING })).mirror).kind).toBe('working')
        expect(stateOf((await harness({ shown: question('make one') })).mirror).kind).toBe('question')
    })
})

test.describe('T1546 a message that waits its turn', () => {
    const queued = async (h: Harness) => {
        await h.chat.subscribe(ID)
        expect(await h.chat.send(ID, 'for later')).toEqual({ status: 'queued' })
    }

    test('it stays, and the Chat says why and where to look', async () => {
        const h = await harness({ shown: WORKING })
        await queued(h)
        h.follow(false)
        h.show(question('make another'))
        await expect.poll(async () => (await h.chat.getConversation(ID)).queueHeld, { timeout: 8_000 }).toMatchObject({ reason: 'screen_behind', message: expect.stringContaining('Open the Terminal') })
        const { queued: rows, queueHeld } = await h.chat.getConversation(ID)
        expect(rows.map((row) => row.text)).toEqual(['for later'])
        // by the reason itself: the words of the message may change
        expect(heldWords(queueHeld!.reason, '')).toContain("cannot read the terminal's screen")
        expect(await h.chat.sendQueuedNow(ID, rows[0].id)).toMatchObject({ status: 'rejected', reason: 'no_input_line' })
        expect(h.keys).toEqual([])
        h.chat.forget(ID)
    })

    test('sent, and the copy stopped after Enter: kept as «not known», and Retry does not type it again', async () => {
        const h = await harness({ shown: WORKING, stop: 'after Enter' })
        await queued(h)
        h.show(box())
        await expect.poll(async () => (await h.chat.getConversation(ID)).unsent?.map(({ text, reason }) => ({ text, reason })), { timeout: 15_000 }).toEqual([{ text: 'for later', reason: 'not_known' }])
        const before = h.keys.length
        const [row] = (await h.chat.getConversation(ID)).unsent!
        expect(await h.chat.sendQueuedNow(ID, row.id)).toMatchObject({ status: 'rejected' })
        expect(h.keys.length).toBe(before)
        h.chat.forget(ID)
    })
})

test.describe('T1546 soon after the app started, when nothing was typed into the session yet', () => {
    /** The app opened the agent again; its input box is up. */
    const reopened = async () => {
        const h = await harness({ session: { cliSessionId: 'c1', cliCommand: 'claude' }, deps: { reopenPending: () => true } })
        h.manager.events.emit('created', ID, COLS, ROWS)
        h.manager.events.emit('startCommandTyped', ID)
        await new Promise((resolve) => setTimeout(resolve, 5))
        h.show(box())
        await h.mirror.flush(ID)
        return h
    }
    const catchUp = (h: Harness): void => {
        h.follow(true)
        const mirror = (h.mirror as unknown as { mirrors: Map<string, { parsedCount: number; outputCount: number }> }).mirrors.get(ID)!
        mirror.parsedCount = mirror.outputCount
        h.show(box())
    }
    const took = async (work: Promise<unknown>): Promise<{ answer: unknown; seconds: number }> => {
        const from = Date.now()
        return { answer: await work, seconds: (Date.now() - from) / 1000 }
    }

    test('the copy stands still: refused for that, not as an agent that is not back', async () => {
        const h = await reopened()
        h.follow(false)
        h.show(question('make another'))
        const first = await took(refused(h.api.sendInput(ID, { text: 'api words' })))
        expect(first.answer).toMatchObject({ code: 'screen_behind', written: false, message: INPUT_REFUSED })
        expect(first.seconds).toBeLessThan(10)
        expect(h.keys).toEqual([])
    })

    test('refused once, then it follows again and stands still for a moment: the next one is waited for and typed', async () => {
        const h = await reopened()
        h.follow(false)
        h.show(['still drawing'])
        await refused(h.api.sendInput(ID, { text: 'first words' }))
        catchUp(h)
        await h.mirror.flush(ID)
        h.follow(false)
        h.show(['drawing again'])
        setTimeout(() => catchUp(h), 2_500)
        await h.api.sendInput(ID, { text: 'next words' })
        expect(h.keys).toEqual(['next words', '\r'])
    })

    test('it stands still for a moment and follows again: typed', async () => {
        const h = await reopened()
        h.follow(false)
        h.show(['still drawing'])
        setTimeout(() => catchUp(h), 2_500)
        await h.api.sendInput(ID, { text: 'api words' })
        expect(h.keys).toEqual(['api words', '\r'])
    })

    test('force types without it, once it is known to stand still', async () => {
        const h = await reopened()
        h.follow(false)
        h.show(question('make another'))
        await refused(h.api.sendInput(ID, { keys: ['ctrl-c'], force: true }))
        expect(h.keys).toEqual(['\x03'])
    })
})

test.describe('T1546 what is told of a session by an old screen', () => {
    /** A queued message that was typed and whose Enter was withheld, while the copy stands still on the empty box. */
    const left = async (words: string, shown?: string[]) => {
        const h = await harness({ shown: WORKING, stop: 'after the words' })
        await h.chat.subscribe(ID)
        expect(await h.chat.send(ID, words)).toEqual({ status: 'queued' })
        h.show(box())
        const row = async (): Promise<string | undefined> => (await h.chat.getConversation(ID)).unsent?.[0]?.reason
        await expect.poll(row, { timeout: 15_000 }).toBe('not_submitted')
        return { ...h, row, catchUp: async (rows: string[]) => {
            h.follow(true)
            // what the copy missed is given to it again, as a terminal that is drawn anew
            const mirror = (h.mirror as unknown as { mirrors: Map<string, { parsedCount: number; outputCount: number }> }).mirrors.get(ID)!
            mirror.parsedCount = mirror.outputCount
            h.show(rows)
            await h.mirror.flush(ID)
        }, shown }
    }

    test('a message left in the input line stays so while the copy stands still, and changes again once it follows', async () => {
        const h = await left('for later')
        for (let i = 0; i < 4; i++) {
            h.show(['the terminal went on'])
            expect(await h.row()).toBe('not_submitted')
        }
        await h.catchUp(box('for later'))
        expect(await h.row()).toBe('not_submitted')
        h.show(box())
        expect(await h.row()).toBe('not_submitted')
        h.show(box())
        expect(await h.row()).toBe('left_input')
        h.chat.forget(ID)
    })

    test('Retry the moment it follows again, the words gone meanwhile: not typed a second time', async () => {
        const h = await left('for later')
        const [row] = (await h.chat.getConversation(ID)).unsent!
        const before = h.keys.length
        await h.catchUp(box())
        expect(await h.chat.sendQueuedNow(ID, row.id)).toMatchObject({ status: 'rejected', reason: 'empty' })
        expect(h.keys.length).toBe(before)
        expect(await h.row()).toBe('left_input')
        h.chat.forget(ID)
    })

    test('the same for a long message that the agent folds into one placeholder', async () => {
        const h = await left('one\ntwo\nthree')
        for (let i = 0; i < 3; i++) {
            await (i === 0 ? h.catchUp(box('[Pasted text #1 +2 lines]')) : Promise.resolve(h.show(box('[Pasted text #1 +2 lines]'))))
            expect(await h.row()).toBe('not_submitted')
        }
        h.show(box())
        await h.row()
        h.show(box())
        expect(await h.row()).toBe('left_input')
        h.chat.forget(ID)
    })

    test('a wait does not take it for a rest: the time runs out, and the answer says that the screen is not all there', async () => {
        const wait = async (h: Harness): Promise<{ timedOut: boolean; partial: boolean }> => {
            const { timedOut, session } = await h.api.waitForIdle(ID, { timeoutMs: 2_500, quietMs: 500 })
            return { timedOut, partial: session.screenPartial }
        }
        const controlled = { aiControl: { client: 't', since: 1 } }
        expect(await wait(await harness({ stop: 'before', session: controlled }))).toEqual({ timedOut: true, partial: true })
        expect(await wait(await harness({ session: controlled }))).toEqual({ timedOut: false, partial: false })
        // a program that ended prints nothing more: that is known without its screen
        const ended = await harness({ stop: 'before', session: controlled })
        ended.manager.events.emit('exited', ID, { by: 'program', exitCode: 0 })
        const from = Date.now()
        expect((await wait(ended)).timedOut).toBe(false)
        expect(Date.now() - from).toBeLessThan(2_000)
    })
})

test.describe('T1546 the person who sent it reads why', () => {
    test('a Chat message: the words that say to go on in the Terminal, however often it is sent', async () => {
        const h = await harness({ stop: 'before' })
        for (let i = 0; i < 3; i++) expect(await h.chat.send(ID, 'chat words')).toEqual({ status: 'rejected', reason: 'no_input_line', message: CHAT_REFUSED })
        expect(h.keys).toEqual([])
    })

    test("a bot's wake: refused with the same step, and nothing typed", async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1546-'))
        try {
            fs.mkdirSync(path.join(root, 'scout'))
            fs.writeFileSync(path.join(root, 'scout', 'SOUL.md'), 'scout')
            const h = await harness({ stop: 'before' })
            const bots = new BotService({
                root: () => root, exited: () => false, close: () => undefined,
                sessions: () => [{ id: ID, name: 'scout', bot: 'scout', workspacePath: path.join(root, 'scout') }],
                send: async (id: string, text: string, client: string, caller: string | undefined, guard: object) => (await h.api.sendInput(id, { text, client, caller, refuseDraft: true, ...guard } as never)).submitted
            } as unknown as BotServiceDeps)
            for (let i = 0; i < 2; i++) expect(await refused(bots.wake('scout', 'look at the queue', 'api', { client: 'app' }))).toEqual({ status: 409, code: 'screen_behind', written: false, message: INPUT_REFUSED })
            expect(h.keys).toEqual([])
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})

test.describe('T1546 the rest', () => {
    test('force types without the copy, as before', async () => {
        const h = await harness({ stop: 'before' })
        await refused(h.api.sendInput(ID, { text: 'forced', submit: false, force: true }))
        await refused(h.api.sendInput(ID, { keys: ['ctrl-c'], force: true }))
        expect(h.keys).toEqual(['forced', '\x03'])
    })

    test("a plain shell's session is refused the same way, and types as before while it follows", async () => {
        const behind = await harness({ agent: undefined, shown: ['shop % '], stop: 'before' })
        expect(await refused(behind.api.sendInput(ID, { text: 'ls' }))).toMatchObject({ code: 'screen_behind' })
        expect(behind.keys).toEqual([])
        const follows = await harness({ agent: undefined, shown: ['shop % '] })
        await follows.api.sendInput(ID, { text: 'ls' })
        expect(follows.keys).toEqual(['ls', '\r'])
    })

    test('what a person types in the terminal goes', async () => {
        const h = await harness({ stop: 'before' })
        expect(h.manager.writeInput(ID, 'y', 'direct')).toBe(true)
        expect(h.keys).toEqual(['y'])
    })

    test('a session whose input box cannot be read is not closed as one without a draft', async () => {
        const h = await harness({ stop: 'before' })
        expect(await refused(h.api.closeSessionUnlessDraft(ID))).toMatchObject({ code: 'screen_behind' })
        expect(h.closed).toEqual([])
        const hidden = await harness({ stop: 'before', session: { hidden: true } })
        expect(await hidden.api.closeIfUntouched(ID)).toBe(false)
    })

    test('a read says that the screen is not all there', async () => {
        const h = await harness({ stop: 'before' })
        expect((await h.api.readOutput(ID)).session.screenPartial).toBe(true)
        expect((await (await harness()).api.readOutput(ID)).session.screenPartial).toBe(false)
    })

    test('a line from the panel beside the Board or the Map', async () => {
        const typed: string[] = []
        const send = (caughtUp: boolean) => sendShellLine(ID, { text: 'ls', front: { kind: 'shell' } }, {
            terminals: { hasTerminal: () => true, frontProgram: async () => ({ kind: 'shell' }), mayHoldLine: () => false, sharesKeyboard: () => false, startFailure: () => null, awaitsNewShell: () => false, writeInput: (_id: string, data: string) => { typed.push(data); return true } },
            mirror: { has: () => true, flush: async () => caughtUp, hasExited: () => false, usesWholeScreen: () => false, rowsToCursor: () => [], lineToCursor: () => 'shop % ', size: () => ({ cols: COLS, rows: ROWS }) },
            refusal: () => null, inLane: (_id: string, work: () => Promise<unknown>) => work(), mask: {}
        } as unknown as ShellLineDeps)
        expect(await send(false)).toEqual({ status: 'rejected', reason: 'closed', message: expect.stringContaining('Go to the session') })
        expect(typed).toEqual([])
        expect(await send(true)).toEqual({ status: 'sent' })
        expect(typed.join('')).toBe('ls\r')
    })

    test('a startup question is answered only from a view that shows all it was given', async () => {
        const answered = async (caughtUp: (keys: string[]) => boolean): Promise<string[]> => {
            const keys: string[] = []
            const rows = [' Trust this folder?', ' ❯ No, exit', '   Yes, I trust this folder', ' enter to confirm · esc to cancel']
            let parsed = (): void => undefined
            const stop = watchStartupPrompts({
                rows: rows.length, buffer: { active: { baseY: 0, getLine: (row) => ({ translateToString: () => rows[row] }) } },
                onWriteParsed: (listener) => { parsed = listener; return { dispose: () => undefined } }
            }, (key) => keys.push(key), () => caughtUp(keys))
            parsed()
            await new Promise((resolve) => setTimeout(resolve, 2_300))
            stop()
            return keys
        }
        // the third: behind once the arrow went, so Enter does not follow it
        expect(await Promise.all([answered(() => false), answered(() => true), answered((keys) => keys.length === 0)])).toEqual([[], ['\x1b[B', '\r'], ['\x1b[B']])
    })

    test('a finished session tells the one above only once its own screen can be read', async () => {
        const told = async (caughtUp: boolean): Promise<string[]> => {
            const typed: string[] = []
            const kept: Record<string, unknown> = { finishedRequests: [{ parent: 'up', child: 'down', at: 1 }] }
            const sessions = new FinishedSessions({
                store: { get: (key) => kept[key], set: (key, value) => { kept[key] = value } }, enabled: () => true, quietMs: 0, restoreGraceMs: 0,
                session: () => ({ name: 'one', agent: true, local: true }), related: () => true, settle: async () => caughtUp,
                activity: () => ({ state: 'resting', changedAt: 1 }), lastWords: async () => ({ text: 'done' }), now: () => 1_000,
                attempt: async (_id, text) => { typed.push(text); return { status: 'sent' } }, onTyped: () => undefined
            })
            await sessions.tick()
            return typed
        }
        expect((await told(false)).length).toBe(0)
        expect((await told(true)).length).toBe(1)
    })

    test('a first prompt given with the start command: the old screen is no news of it', async () => {
        const look = (caughtUp: boolean): Promise<string | null> => {
            const starts = new AgentStarts({
                front: async () => ({ kind: 'claude', pid: 7 }), registry: () => null, conversationId: () => undefined, spokeSince: () => false, isAlive: () => true,
                files: { remove: () => undefined }, screen: { flush: async () => caughtUp, showsAwaitingInput: () => true, showsBusy: () => false, showsUnusedInputBox: () => false, lastOutputAt: () => 0 }
            } as unknown as AgentStartDeps)
            return (starts as unknown as { look(id: string, handover: unknown): Promise<string | null> }).look(ID, { agent: 'claude', handedAt: 5_000 })
        }
        expect([await look(false), await look(true)]).toEqual([null, 'question'])
    })
})
