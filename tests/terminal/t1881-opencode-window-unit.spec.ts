import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { heldWords } from '../../src/renderer/src/components/ChatView/QueuedMessages'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TerminalManager } from './fixtures/terminal-manager'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const ID = 'window'
const WORDS = 'words for the agent'
const COMMAND = '/goldreview'
const PRESS = '\x1b[<0;9;3M'
const RELEASE = '\x1b[<0;9;3m'
const WHEEL = '\x1b[<65;9;3M'

type Runs = [column: number, colour: string][]
interface Frame { cols: number; rows: string[]; backgrounds: Record<string, Runs> }
interface Head { name: string; cols: number; height: number; rows: [string, string]; backgrounds: [Runs, Runs] }
/** OpenCode 2.5.1, recorded with an empty home. `heads` keep only a window's first row and the one above it. */
const recorded: { frames: Record<string, Frame>; heads: Head[] } =
    JSON.parse(readFileSync(path.join(__dirname, 'fixtures/opencode/2.5.1/windows.json'), 'utf8'))
const ordinary = ['home', 'idle', 'quoted', 'quoted-80x24', 'command-menu', 'toast']

function draw({ cols, rows, backgrounds }: Frame): string {
    const painted = rows.map((text, row) => (backgrounds[row] ?? [[0, 'd']]).map(([start, colour], at, runs) => {
        const paint = colour === 'd' ? '\x1b[49m' : `\x1b[48;2;${[1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)).join(';')}m`
        return paint + text.padEnd(cols).slice(start, runs[at + 1]?.[0] ?? cols)
    }).join('') + '\x1b[0m')
    return '\x1b[?1049h\x1b[?2004h\x1b[?7l\x1b[2J' + painted.map((row, i) => `\x1b[${i + 1};1H${row}`).join('')
}

function screen() {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', ID, 160, 48)
    const show = (frame: Frame): void => {
        events.emit('resized', ID, frame.cols, frame.rows.length)
        events.emit('output', ID, draw(frame))
    }
    return { events, mirror, show }
}

/** The recorded idle screen with `draft` in its input. */
const idle = (draft = ''): Frame => {
    const frame = recorded.frames.idle
    const row = frame.rows.findLastIndex((line) => /^\s*╹▀/.test(line)) - 3
    return { ...frame, rows: frame.rows.map((line, at) => at === row ? line.replace(/┃.*/, '┃  ' + draft) : line) }
}
const window = recorded.frames.actions

async function windowOn(frame: Frame): Promise<boolean> {
    const { mirror, show } = screen()
    show(frame)
    expect(await mirror.flush(ID)).not.toBe(false)
    return mirror.opencodeWindow(ID)
}

for (const [name, frame] of Object.entries(recorded.frames)) {
    test('T1881 recorded OpenCode screen ' + name, async () => {
        expect(await windowOn(frame)).toBe(!ordinary.includes(name))
    })
}

test('T1881 every recorded window, size and theme', async () => {
    const missed: string[] = []
    for (const { name, cols, height, rows, backgrounds } of recorded.heads) {
        const head = Math.round(height / 4) + 1
        const frame = {
            cols, rows: Array.from({ length: height }, (_, row) => row === head - 1 ? rows[0] : row === head ? rows[1] : ''),
            backgrounds: { [head - 1]: backgrounds[0], [head]: backgrounds[1] }
        }
        if (!await windowOn(frame)) missed.push(name)
    }
    expect(recorded.heads.length).toBeGreaterThan(80)
    expect(missed).toEqual([])
})

test('T1881 a window row quoted at the place of a window is no window', async () => {
    const { cols, rows, backgrounds } = window
    const head = Math.round(rows.length / 4) + 1
    const plain = recorded.frames.idle.backgrounds[head]
    expect(await windowOn({ cols, rows, backgrounds: { [head - 1]: plain, [head]: plain } })).toBe(false)
    const aside = (runs: Runs): Runs => runs.map(([column, colour]) => [column && column - 20, colour])
    const shifted = {
        cols, rows: rows.map((line, row) => row === head ? line.slice(20) : line),
        backgrounds: { [head - 1]: aside(backgrounds[head - 1]), [head]: aside(backgrounds[head]) }
    }
    expect(await windowOn(shifted)).toBe(false)
    const lower = { cols, rows: ['', ...rows.slice(0, -1)], backgrounds: { [head]: backgrounds[head - 1], [head + 1]: backgrounds[head] } }
    expect(await windowOn(lower)).toBe(false)
})

type Route = 'Chat' | 'API' | 'API agent' | 'loop' | 'notice' | 'bot'
type Step = 'before' | 'typed' | 'entered'

/** `at(step)` runs in the middle of the checks before the text, when it is typed, and when its Enter went out. */
function session(at: (step: Step, run: { show: (frame: Frame) => void; hand: (data: string) => void }) => void = () => {}, agent: string | undefined = 'opencode') {
    const { events, mirror, show } = screen()
    show(idle())
    const manager = new TerminalManager()
    ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set(ID, { pid: 42, write: () => {} })
    const hand = (data: string): void => void expect(manager.writeInput(ID, data)).toBe(true)
    const writes: string[] = []
    const writeInput = (_id: string, data: string): true => {
        const words = data.replace(/\x1b\[20[01]~/g, '')
        writes.push(words)
        show(idle(data === '\r' ? '' : words))
        at(data === '\r' ? 'entered' : 'typed', { show, hand })
        return true
    }
    let looks = 0
    const flush = mirror.flush.bind(mirror)
    mirror.flush = async (id) => {
        if (sending && !writes.length && ++looks === 2) at('before', { show, hand })
        return flush(id)
    }
    let sending = false
    const quiet = new Proxy({}, { get: () => () => false })
    const row: { id: string; name: string; cliToolName?: string; cliSessionId?: string; remote?: object } = { id: ID, name: 'S', ...(agent ? { cliToolName: agent } : {}), cliSessionId: 'current' }
    const api = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/w', sessions: [row] }] : undefined, set: () => {} },
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, writeInput,
            personTypedSince: manager.personTypedSince.bind(manager), noticeInterruptedSince: manager.noticeInterruptedSince.bind(manager),
            mouseButtonSince: manager.mouseButtonSince.bind(manager),
            foregroundBotProcess: async () => '42', foregroundProgram: async () => '42', foregroundReader: async () => 'program'
        },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        reopenPending: () => true
    } as unknown as ControlApiDeps)
    /** The app typed the start command of the agent just now: the session still counts as opening. */
    const opens = (): void => void events.emit('startCommandTyped', ID)
    const send = (route: Route, text: string): Promise<unknown> => {
        sending = true
        switch (route) {
            case 'Chat': return api.typeForChat(ID, text)
            // as ControlApiServer calls it, without and with `requireAgent`
            case 'API': return api.sendInput(ID, { text, client: 't1881', mayStartShell: true })
            case 'API agent': return api.sendInput(ID, { text, client: 't1881', mayStartShell: true, requireForeground: 'not-shell', holdFromShell: 'known' })
            case 'loop': return api.typeIntoLoop(ID, text, 'opencode')
            case 'notice': return api.typeForChat(ID, text, undefined, undefined, { noticeSince: performance.now() })
            case 'bot': return api.sendInput(ID, { text, client: 't1881', requireForeground: 'not-shell', refuseDraft: true })
        }
    }
    const typed = async () => {
        await mirror.flush(ID)
        return mirror.opencodeInput(ID)?.typed
    }
    const title = (name: string): void => void events.emit('output', ID, `\x1b]0;${name}\x07`)
    return { api, mirror, writes, send, show, hand, typed, title, opens, row, left: false }
}

const refused = { code: 'awaiting_input', details: { written: false, windowOpen: true } }
const unknown = { code: 'outcome_unknown', details: { written: true } }
const routes: Route[] = ['Chat', 'API', 'API agent', 'loop', 'notice', 'bot']

for (const route of routes) {
    for (const text of [WORDS, COMMAND, '!ls']) {
        test(`T1881 ${route} types nothing of ${text} into an open window`, async () => {
            const run = session()
            run.show(window)
            const sent = run.send(route, text)
            if (route === 'loop') expect(await sent).toBe('asking')
            else await expect(sent).rejects.toMatchObject(refused)
            expect(run.writes).toEqual([])
            run.show(idle())
            const again = await run.send(route, text)
            if (route === 'loop') expect(again).toBe('submitted')
            expect(run.writes.filter((data) => data === '\r')).toHaveLength(1)
        })
    }
    test(`T1881 ${route} types nothing when the window opens during the last checks`, async () => {
        const run = session((step, { show }) => { if (step === 'before') show(window) })
        const sent = run.send(route, WORDS)
        if (route === 'loop') expect(await sent).toBe('asking')
        else await expect(sent).rejects.toMatchObject(refused)
        expect(run.writes).toEqual([])
    })
    for (const [name, change] of Object.entries({
        'a window': ({ show }) => show(window), 'a press': ({ hand }) => hand(PRESS), 'a release': ({ hand }) => hand(RELEASE)
    } satisfies Record<string, Parameters<typeof session>[0] extends ((step: Step, run: infer R) => void) | undefined ? (run: R) => void : never>)) {
        for (const text of [WORDS, COMMAND]) {
            test(`T1881 ${route} presses no Enter for ${text} after ${name}`, async () => {
                const run = session((step, hands) => { if (step === 'typed') change(hands) })
                const sent = run.send(route, text)
                if (route === 'loop') expect(await sent).toBe('unknown')
                else await expect(sent).rejects.toMatchObject(unknown)
                expect(run.writes).toEqual([text])
            })
        }
    }
    test(`T1881 ${route} goes on after a wheel turn`, async () => {
        const run = session((step, { hand }) => { if (step !== 'entered') hand(WHEEL) })
        await run.send(route, WORDS)
        expect(run.writes).toEqual([WORDS, '\r'])
    })
}

for (const late of [0, 400]) {
    test(`T1881 a click just before sending is waited out, its window ${late}ms late`, async () => {
        const run = session()
        run.hand(RELEASE)
        setTimeout(() => run.show(window), late)
        await expect(run.send('Chat', WORDS)).rejects.toMatchObject(refused)
        expect(run.writes).toEqual([])
    })
}

const inUse = { code: 'input_busy', details: { written: false, terminalUsed: true } }
const draft = { code: 'input_busy', details: { written: false } }
const LEFT = '\x1b[D'
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Nothing of ours is typed, and whoever sent it is told so. */
async function untouched(run: ReturnType<typeof session>, route: Route, sent: Promise<unknown>, result: 'used' | 'busy' = 'used'): Promise<void> {
    if (route === 'loop') expect(await sent).toBe(result)
    else await expect(sent).rejects.toMatchObject(result === 'used' ? inUse : draft)
    await pause(2_000)
    expect(run.writes).toEqual([])
}

/** A person types into the input, a key at a time. */
function types(run: Pick<ReturnType<typeof session>, 'hand' | 'show'>, text: string, every: number): void {
    for (let at = 0; at < text.length; at++) setTimeout(() => {
        run.hand(text[at])
        run.show(idle(text.slice(0, at + 1)))
    }, (at + 1) * every)
}

for (const route of routes) {
    for (const [name, first] of [['a click', RELEASE], ['a key', LEFT]]) {
        test(`T1883 ${route} types nothing after the words someone goes on typing, begun with ${name}`, async () => {
            const run = session()
            run.hand(first)
            await pause(60)
            const sent = run.send(route, WORDS)
            types(run, 'delete the old', 30)
            await untouched(run, route, sent)
            expect(await run.typed()).toBe('delete the old')
        })
        test(`T1883 ${route} gives up while someone types for five seconds, begun with ${name}`, async () => {
            const run = session()
            run.hand(first)
            await pause(60)
            const start = Date.now()
            const sent = run.send(route, WORDS)
            types(run, 'person keeps typing a very long sentence without a stop', 90)
            await sent.catch(() => undefined)
            expect(Date.now() - start).toBeLessThan(3_100)
            await untouched(run, route, sent)
        })
    }
    test(`T1883 ${route} types nothing once another conversation may be open`, async () => {
        const run = session()
        run.hand(RELEASE)
        await pause(60)
        const sent = run.send(route, WORDS)
        setTimeout(() => run.hand(RELEASE), 250)
        await untouched(run, route, sent)
    })
    test(`T1883 ${route} goes on when only the name of the conversation changed after a click`, async () => {
        const run = session()
        run.title('OC | One')
        run.hand(RELEASE)
        await pause(60)
        const sent = run.send(route, WORDS)
        setTimeout(() => run.title('OC | Two'), 250)
        await sent
        expect(run.writes).toEqual([WORDS, '\r'])
    })
    for (const late of [0, 400, 850]) {
        test(`T1883 ${route} goes once right after the key that closed the window, ${late}ms late on the screen`, async () => {
            const run = session()
            run.show(window)
            await run.mirror.flush(ID)
            run.hand('\x1b')
            setTimeout(() => run.show(idle()), late)
            await run.send(route, WORDS)
            expect(run.writes).toEqual([WORDS, '\r'])
        })
    }
    test(`T1883 ${route} goes on when a new name came without anyone at the terminal`, async () => {
        const run = session()
        run.title('OC | One')
        const start = Date.now()
        const sent = run.send(route, WORDS)
        run.title('OC | Two')
        await sent
        expect(run.writes).toEqual([WORDS, '\r'])
        expect(Date.now() - start).toBeLessThan(2_500)
    })
}

for (const route of ['Chat', 'API', 'API agent', 'bot'] as const) {
    test(`T1883 ${route} types nothing after words typed while the agent still counted as opening`, async () => {
        const run = session()
        run.opens()
        run.show(idle())
        await pause(60)
        const sent = run.send(route, WORDS)
        types(run, 'my own words', 30)
        await untouched(run, route, sent, 'busy')
    })
    test(`T1883 ${route} types nothing after words typed into an input that opened meanwhile`, async () => {
        const run = session()
        run.show({ ...idle(), rows: idle().rows.map(() => ''), backgrounds: {} })
        run.opens()
        const sent = run.send(route, WORDS)
        await pause(500)
        run.show(idle())
        types(run, 'my own words', 30)
        await untouched(run, route, sent, 'busy')
    })
    test(`T1883 ${route} goes on after a start question was answered`, async () => {
        const run = session()
        run.show({ ...idle(), rows: idle().rows.map(() => ''), backgrounds: {} })
        run.opens()
        const sent = run.send(route, WORDS)
        await pause(500)
        run.hand('y')
        run.show(idle())
        await sent
        expect(run.writes).toEqual([WORDS, '\r'])
    })
}

test('T1883 forced text waits for no one either', async () => {
    const run = session()
    run.hand(RELEASE)
    await pause(60)
    const sent = run.api.sendInput(ID, { text: WORDS, force: true, client: 't1883' })
    types(run, 'delete the old', 30)
    await untouched(run, 'API', sent)
})

/** The Chat over the same terminal. `turn` runs each time a message is about to be typed. */
function chatOf(run: ReturnType<typeof session>, turn: (time: number, options: { received: { at: number } }) => unknown): ConversationService {
    let times = 0
    return new ConversationService({
        reader: { read: () => null, forget: () => {}, locate: () => null }, mirror: run.mirror,
        session: () => run.row, hasTerminal: () => true, hookRunning: () => false,
        agentProcess: async () => run.left ? null : '42', write: () => {}, writeInput: () => true, listCommands: () => [], onChange: () => {},
        type: async (id: string, text: string, allowed: () => boolean, agent: string, options: { received: { at: number } }) => {
            await turn(++times, options)
            return run.api.typeForChat(id, text, allowed, agent, options)
        }
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
}

const texts = (run: ReturnType<typeof session>): string[] => run.writes.filter((data) => data !== '\r')

async function seen(chat: ConversationService): Promise<{ queued: string[]; unsent: string[]; why: string[] }> {
    const { queued, unsent = [], queueHeld } = await chat.getConversation(ID)
    if (queueHeld?.reason === 'terminal_used') expect(heldWords(queueHeld.reason, queueHeld.message)).toMatch(/^Waiting — Someone used the terminal.*conversation is open.*press Send now\.$/)
    return { queued: queued.map(({ text }) => text), unsent: unsent.map(({ text, reason }) => text + ': ' + reason), why: unsent.map(({ message }) => message) }
}

const works = (run: ReturnType<typeof session>): void => {
    const working = idle()
    const last = working.rows.findLastIndex((row) => row.trim())
    run.show({ ...working, rows: working.rows.map((line, at) => at === last ? '  ⬝■■■■■■⬝  esc interrupt' : line) })
}

/** Messages wait for the turn to end. The answer ends it. */
async function twoWait(run: ReturnType<typeof session>, chat: ConversationService, words = ['first', 'second']): Promise<() => void> {
    chat.subscribe(ID)
    works(run)
    for (const text of words) expect(await chat.send(ID, text)).toMatchObject({ status: 'queued' })
    return () => run.show(idle())
}

/** They wait in place because someone used the terminal at the first one's turn. */
async function paused(words = ['first', 'second']) {
    const run = session()
    let atTurn: (() => unknown) | undefined = () => run.hand(RELEASE)
    const chat = chatOf(run, () => {
        const act = atTurn
        atTurn = undefined
        return act?.()
    })
    ;(await twoWait(run, chat, words))()
    await settle(16)
    expect(await seen(chat)).toEqual({ queued: words, unsent: [], why: [] })
    expect((await chat.getConversation(ID)).queueHeld).toMatchObject({ reason: 'terminal_used' })
    expect(run.writes).toEqual([])
    return { run, chat, atNextTurn: (act: () => unknown) => { atTurn = act }, touchAgain: () => { atTurn = () => run.hand(RELEASE) }, now: async (at = 0, from?: Parameters<typeof chat.send>[2]) => chat.sendQueuedNow(ID, (await chat.getConversation(ID)).queued[at].id, from) }
}

const settle = async (rounds = 60): Promise<void> => { for (let i = 0; i < rounds; i++) await pause(250) }

/** What the title does as someone uses the terminal, from the one it had when the messages were written. */
const titles: Record<string, [before: string | null, after: string | null]> = {
    'the same conversation got a new name': ['OC | One', 'OC | Two'], 'the name went away': ['OC | One', ''],
    'both conversations have one name': ['OC | One', 'OC | One'], 'no name ever comes': [null, null]
}
for (const [name, [before, after]] of Object.entries(titles)) {
    test(`T1883 waiting messages are left to the person who used the terminal: ${name}`, async () => {
        const run = session()
        const chat = chatOf(run, (time) => {
            if (time > 1) return
            run.hand(RELEASE)
            if (after !== null) run.title(after)
        })
        if (before !== null) run.title(before)
        ;(await twoWait(run, chat))()
        await settle()
        expect(await seen(chat)).toEqual({ queued: ['first', 'second'], unsent: [], why: [] })
        expect(run.writes).toEqual([])
        expect(await chat.sendQueuedNow(ID, (await chat.getConversation(ID)).queued[0].id)).toEqual({ status: 'sent' })
        await settle()
        expect(run.writes).toEqual(['first', '\r', 'second', '\r'])
        chat.unsubscribe(ID)
    })
    test(`T1883 waiting messages go once each with no one at the terminal: ${name}`, async () => {
        const run = session()
        const chat = chatOf(run, () => { if (after !== null) run.title(after) })
        if (before !== null) run.title(before)
        ;(await twoWait(run, chat))()
        await settle()
        expect(run.writes).toEqual(['first', '\r', 'second', '\r'])
        chat.unsubscribe(ID)
    })
}

for (const count of [51, 200]) {
    test(`T1883 none of ${count} waiting messages is lost when someone used the terminal`, async () => {
        const words = Array.from({ length: count }, (_, at) => 'message-' + at)
        const { run, chat, now, touchAgain } = await paused(words)
        touchAgain()
        expect(await now()).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        await settle(16)
        expect(await seen(chat)).toEqual({ queued: words, unsent: [], why: [] })
        expect(await now()).toEqual({ status: 'sent' })
        expect(texts(run)).toEqual(['message-0'])
        chat.unsubscribe(ID)
    })
}

const wrote = (run: ReturnType<typeof session>, text: string): boolean => run.writes.includes(text)
for (const moment of ['before the press', 'during the checks', 'right before the text']) {
    test(`T1883 a waiting message of a phone that lost access ${moment} is not typed for the Mac either`, async () => {
        const { run, chat, now } = await paused(['first'])
        let allowed = true
        const phone = { origin: 'device:1', allowed: () => allowed }
        expect(await chat.send(ID, 'from the phone', phone)).toMatchObject({ status: 'queued' })
        if (moment === 'before the press') allowed = false
        const revoke = (): void => { allowed = false }
        if (moment === 'during the checks') setTimeout(revoke, 0)
        if (moment === 'right before the text') {
            const flush = run.mirror.flush.bind(run.mirror)
            let looks = 0
            run.mirror.flush = async (id) => {
                const done = await flush(id)
                if (++looks === 4) revoke()
                return done
            }
        }
        expect(await now(1)).toMatchObject({ status: 'rejected', reason: 'revoked' })
        await settle(16)
        expect(wrote(run, 'from the phone')).toBe(false)
        expect((await seen(chat)).queued).toEqual(['first'])
        chat.unsubscribe(ID)
    })
}

test('T1883 a pause outlasts the next turn, a screen that is behind, a question and a window', async () => {
    const { run, chat, now } = await paused()
    const held = async (): Promise<void> => {
        await settle(16)
        expect(await seen(chat)).toEqual({ queued: ['first', 'second'], unsent: [], why: [] })
        expect((await chat.getConversation(ID)).queueHeld).toMatchObject({ reason: 'terminal_used' })
        expect(run.writes).toEqual([])
    }
    works(run)
    await held()
    run.show(idle())
    await held()
    const flush = run.mirror.flush.bind(run.mirror)
    run.mirror.flush = async () => false
    await held()
    run.mirror.flush = flush
    await held()
    const asks = run.mirror.asksQuestion.bind(run.mirror)
    run.mirror.asksQuestion = () => true
    await held()
    run.mirror.asksQuestion = asks
    await held()
    run.show(window)
    await held()
    run.show(idle())
    await held()
    expect(await now()).toEqual({ status: 'sent' })
    await settle()
    expect(texts(run)).toEqual(['first', 'second'])
    chat.unsubscribe(ID)
})

test('T1883 a pause ends with the last waiting message', async () => {
    for (const end of ['discard', 'edit', 'cancel']) {
        const { run, chat } = await paused()
        if (end === 'cancel') chat.cancelQueued(ID)
        else for (const { id } of (await chat.getConversation(ID)).queued) expect(chat.discardQueued(ID, id)).toBe(true)
        works(run)
        expect(await chat.send(ID, 'later')).toEqual({ status: 'queued' })
        expect((await chat.getConversation(ID)).queueHeld).toBeUndefined()
        run.show(idle())
        await settle()
        expect(texts(run)).toEqual(['later'])
        chat.unsubscribe(ID)
    }
})

test('T1883 one of two discarded does not end the pause, and a new message stands behind', async () => {
    const { run, chat, now } = await paused()
    chat.discardQueued(ID, (await chat.getConversation(ID)).queued[0].id)
    expect((await chat.getConversation(ID)).queueHeld).toMatchObject({ reason: 'terminal_used' })
    expect(await chat.send(ID, 'third')).toMatchObject({ status: 'queued', notice: expect.stringContaining('press Send now') })
    await settle(16)
    expect(await seen(chat)).toEqual({ queued: ['second', 'third'], unsent: [], why: [] })
    expect(run.writes).toEqual([])
    expect(await now()).toEqual({ status: 'sent' })
    await settle()
    expect(texts(run)).toEqual(['second', 'third'])
    chat.unsubscribe(ID)
})

test('T1883 Send now refused again leaves the message in its place', async () => {
    const { run, chat, now, touchAgain } = await paused(['first', 'second', 'third'])
    touchAgain()
    expect(await now(1)).toMatchObject({ status: 'rejected', reason: 'input_busy' })
    await settle(16)
    expect(await seen(chat)).toEqual({ queued: ['first', 'second', 'third'], unsent: [], why: [] })
    expect(run.writes).toEqual([])
    chat.unsubscribe(ID)
})

for (const [name, change, left] of [
    ['the one before it was discarded', (chat, ids) => chat.discardQueued(ID, ids[0]), ['second', 'third', 'fourth']],
    ['the one after it was discarded', (chat, ids) => chat.discardQueued(ID, ids[2]), ['first', 'second', 'fourth']],
    ['a new one came', (chat) => chat.send(ID, 'new'), ['first', 'second', 'third', 'fourth', 'new']]
] as [string, (chat: ConversationService, ids: string[]) => unknown, string[]][]) {
    test(`T1883 Send now refused goes back behind the same message when ${name}`, async () => {
        const { run, chat, now, atNextTurn } = await paused(['first', 'second', 'third', 'fourth'])
        const ids = (await chat.getConversation(ID)).queued.map(({ id }) => id)
        atNextTurn(async () => {
            await change(chat, ids)
            run.hand(RELEASE)
        })
        expect(await now(1)).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        await settle(8)
        expect((await seen(chat)).queued).toEqual(left)
        expect(run.writes).toEqual([])
        expect(await now()).toEqual({ status: 'sent' })
        await settle()
        expect(texts(run)).toEqual(left)
        chat.unsubscribe(ID)
    })
}

for (const how of ['cancelled', 'discarded one by one', 'left by a phone that lost access']) {
    test(`T1883 a new message goes by itself once the paused ones were ${how} during a Send now`, async () => {
        const { run, chat, now, atNextTurn } = await paused(['first'])
        let allowed = true
        await chat.send(ID, 'from the phone', { origin: 'device:1', allowed: () => allowed })
        const [first, phone] = (await chat.getConversation(ID)).queued.map(({ id }) => id)
        atNextTurn(() => {
            if (how === 'cancelled') chat.cancelQueued(ID)
            else if (how === 'discarded one by one') chat.discardQueued(ID, first)
            else {
                chat.discardQueued(ID, first)
                chat.dropQueuedFrom('device:1')
            }
            allowed = false
            return chat.send(ID, 'new')
        })
        expect(phone).toBeTruthy()
        expect(await now(1)).toMatchObject({ status: 'rejected', reason: 'revoked' })
        await settle()
        expect(await seen(chat)).toEqual({ queued: [], unsent: [], why: [] })
        expect(run.writes).toEqual(['new', '\r'])
        chat.unsubscribe(ID)
    })
}

test('T1883 a message that came after the pause goes by itself once the paused ones are gone', async () => {
    const { run, chat } = await paused()
    expect(await chat.send(ID, 'third')).toMatchObject({ status: 'queued', notice: expect.stringContaining('press Send now') })
    for (const { id } of (await chat.getConversation(ID)).queued.slice(0, 2)) chat.discardQueued(ID, id)
    expect((await chat.getConversation(ID)).queueHeld).toBeUndefined()
    await settle()
    expect(run.writes).toEqual(['third', '\r'])
    chat.unsubscribe(ID)
})

test('T1883 Send now refused by a question or a window leaves the others paused', async () => {
    for (const by of ['question', 'window']) {
        const { run, chat, now, atNextTurn } = await paused()
        const { showsAwaitingInput, asksQuestion } = run.mirror
        atNextTurn(() => {
            if (by === 'window') run.show(window)
            else run.mirror.showsAwaitingInput = run.mirror.asksQuestion = () => true
        })
        expect(await now()).toMatchObject({ status: 'rejected' })
        Object.assign(run.mirror, { showsAwaitingInput, asksQuestion })
        run.show(idle())
        await settle()
        expect(await seen(chat)).toEqual({ queued: ['first', 'second'], unsent: [], why: [] })
        expect((await chat.getConversation(ID)).queueHeld).toMatchObject({ reason: 'terminal_used' })
        expect(run.writes).toEqual([])
        chat.unsubscribe(ID)
    }
})

test('T1883 paused messages are still cleared once they have nowhere to go', async () => {
    const other = await paused()
    other.run.row.cliSessionId = 'another'
    expect(await other.now()).toMatchObject({ status: 'rejected', reason: 'conversation_changed' })
    await settle(16)
    expect((await seen(other.chat)).unsent).toEqual(['first: conversation_changed', 'second: conversation_changed'])
    const gone = await paused()
    gone.run.left = true
    await settle(16)
    expect((await seen(gone.chat)).unsent).toEqual(['first: no_agent', 'second: no_agent'])
    const exited = await paused()
    exited.run.mirror.hasExited = () => true
    await settle(16)
    expect((await seen(exited.chat)).unsent).toEqual(['first: exited', 'second: exited'])
    const revoked = await paused(['first'])
    let allowed = true
    await revoked.chat.send(ID, 'from the phone', { origin: 'device:1', allowed: () => allowed })
    allowed = false
    await settle(16)
    expect((await seen(revoked.chat)).queued).toEqual(['first'])
    for (const { run, chat } of [other, gone, exited, revoked]) {
        expect(run.writes).toEqual([])
        chat.unsubscribe(ID)
    }
})

for (const origin of ['the Mac', 'a phone']) {
    test(`T1883 what stood behind a message sent straight from ${origin} waits when that one came back`, async () => {
        const run = session()
        const from = origin === 'a phone' ? { origin: 'device:1', allowed: () => true } : undefined
        let behind: Promise<unknown> | undefined
        const chat = chatOf(run, (time) => {
            if (time > 1) return
            behind = chat.send(ID, 'behind', from)
            run.hand(LEFT)
        })
        chat.subscribe(ID)
        expect(await chat.send(ID, 'straight', from)).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        expect(await behind).toMatchObject({ status: 'queued' })
        await settle()
        expect(await seen(chat)).toEqual({ queued: ['behind'], unsent: [], why: [] })
        expect(run.writes).toEqual([])
        expect(await chat.send(ID, 'straight', from)).toMatchObject({ status: 'queued' })
        expect((await seen(chat)).queued).toEqual(['behind', 'straight'])
        chat.unsubscribe(ID)
    })
}

for (const route of ['Chat', 'API', 'API agent', 'notice', 'bot'] as const) {
    for (const [name, before, after, goes] of [
        ['another conversation opened', 'current', 'another', false], ['its conversation was left for an empty one', 'current', undefined, false],
        ['its conversation became known', undefined, 'current', true], ['it stayed', 'current', 'current', true]
    ] as const) {
        test(`T1883 ${route} after a wait in which ${name}`, async () => {
            const run = session()
            run.row.cliSessionId = before
            run.hand(LEFT)
            await pause(60)
            const sent = run.send(route, WORDS)
            setTimeout(() => { run.row.cliSessionId = after }, 340)
            if (goes) await sent
            else await expect(sent).rejects.toMatchObject(inUse)
            expect(run.writes).toEqual(goes ? [WORDS, '\r'] : [])
        })
    }
}

for (const route of ['Chat', 'API', 'API agent', 'loop', 'bot'] as const) {
    for (const [name, after] of [['another conversation', 'another'], ['an empty one', undefined]] as const) {
        test(`T1883 ${route} texts sent in a row do not go to ${name} opened as the first one waited`, async () => {
            const run = session()
            run.hand(LEFT)
            await pause(60)
            const sent = [1, 2, 3].map((n) => run.send(route, 'text ' + n).then(String, (error) => error.code))
            setTimeout(() => { run.row.cliSessionId = after }, 340)
            expect(await Promise.all(sent)).toEqual(Array(3).fill(route === 'loop' ? 'used' : 'input_busy'))
            expect(run.writes).toEqual([])
        })
    }
    test(`T1883 five ${route} texts sent in a row all go when nothing else happens`, async () => {
        const run = session()
        const words = [1, 2, 3, 4, 5].map((n) => 'text ' + n)
        await Promise.all(words.map((text) => run.send(route, text)))
        expect(run.writes).toEqual(words.flatMap((text) => [text, '\r']))
    })
}

type Request = { text?: string; submit?: false; keys?: string[] }
const writesOf = ({ text, submit, keys = [] }: Request): number => (text ? 1 : 0) + (text !== undefined && submit !== false ? 1 : 0) + keys.length

for (const [name, requests] of Object.entries({
    ...Object.fromEntries(['/clear', '/NEW', '/ne', '/cle', '/mine'].map((text) => [text, [{ text }]])),
    ...Object.fromEntries([['enter'], ['right', 'enter', 'right'], ['x', 'backspace', 'enter'], ['tab', 'enter']].map((keys) =>
        [`/new with the keys ${keys.join(' ')}`, [{ text: '/new', submit: false, keys }]])),
    '/new, then its Enter as a key': [{ text: '/new', submit: false }, { keys: ['enter'] }],
    '/new, then its Enter as empty text': [{ text: '/new', submit: false }, { text: '' }]
} satisfies Record<string, Request[]>)) {
    test(`T1883 texts go behind our ${name}`, async () => {
        const count = requests.reduce((sum, one) => sum + writesOf(one), 0)
        const run = session((step) => { if (step === 'entered' && run.writes.length <= count) setTimeout(() => { run.row.cliSessionId = undefined }, 200) })
        run.hand('\x1b')
        await pause(300)
        const words = ['text 1', 'text 2']
        await Promise.all([
            ...requests.map((one) => run.api.sendInput(ID, { ...one, client: 't1881', mayStartShell: true })),
            ...words.map((word) => run.send('API', word))
        ])
        expect(run.writes.slice(count)).toEqual(words.flatMap((word) => [word, '\r']))
    })
}

for (const [name, first] of Object.entries({
    'a path typed and deleted': { text: '/opt/fixture', submit: false, keys: ['ctrl-u'] },
    '/new typed and deleted': { text: '/new', submit: false, keys: ['ctrl-u'] },
    'keys without an Enter': { keys: ['left', 'right'] }
} satisfies Record<string, Request>)) {
    test(`T1883 texts behind ${name} do not go to a conversation opened before them`, async () => {
        const run = session(() => { if (run.writes.length === writesOf(first)) run.row.cliSessionId = 'another' })
        run.hand(LEFT)
        const sent = await Promise.allSettled([
            run.api.sendInput(ID, { ...first, client: 't1881', mayStartShell: true }), run.send('API', 'text 1'), run.send('API', 'text 2')
        ])
        expect(sent.map((one) => one.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
        expect(run.writes).toHaveLength(writesOf(first))
    })
}

for (const route of ['Chat', 'API', 'API agent', 'bot'] as const) {
    test(`T1883 ${route} texts sent in a row to a session that is just opening all go`, async () => {
        const run = session()
        run.row.cliSessionId = undefined
        run.show({ ...idle(), rows: idle().rows.map(() => ''), backgrounds: {} })
        run.opens()
        const words = [1, 2, 3].map((n) => 'text ' + n)
        const sent = words.map((text) => run.send(route, text))
        await pause(300)
        // the app types the start command, on the same way as a person's keys
        run.hand('opencode\r')
        await pause(1_500)
        run.show(idle())
        await Promise.all(sent)
        expect(run.writes).toEqual(words.flatMap((text) => [text, '\r']))
    })
    test(`T1883 ${route} texts sent right behind a /new of ours go where it leads`, async () => {
        const run = session((step) => { if (step === 'entered' && run.writes.length === 2) setTimeout(() => { run.row.cliSessionId = undefined }, 100) })
        const words = ['/new', 'text 1', 'text 2']
        await Promise.all(words.map((text) => run.send(route, text)))
        expect(run.writes).toEqual(words.flatMap((text) => [text, '\r']))
    })
    for (const [name, keys] of Object.entries({ Esc: ['\x1b'], 'a letter taken back': ['a', '\x7f'], 'a click': [PRESS, RELEASE] })) {
        for (const gap of [300, 1_300]) {
            test(`T1883 ${route} texts behind a /new of ours go ${gap}ms after ${name}`, async () => {
                const run = session((step) => { if (step === 'entered' && run.writes.length === 2) setTimeout(() => { run.row.cliSessionId = undefined }, 200) })
                for (const key of keys) run.hand(key)
                await pause(gap)
                const words = ['/new', 'text 1', 'text 2']
                await Promise.all(words.map((text) => run.send(route, text)))
                expect(run.writes).toEqual(words.flatMap((text) => [text, '\r']))
            })
        }
    }
    test(`T1883 ${route} text behind a plain one does not go to a conversation a person opened`, async () => {
        const run = session((step) => { if (step === 'entered') run.row.cliSessionId = 'another' })
        run.hand(LEFT)
        const sent = await Promise.allSettled(['text 1', 'text 2'].map((text) => run.send(route, text)))
        expect(sent.map((one) => one.status)).toEqual(['fulfilled', 'rejected'])
        expect(run.writes).toEqual(['text 1', '\r'])
    })
}

test('T1883 another conversation opened on another Mac during the wait', async () => {
    const run = session()
    const conversation = { agent: 'opencode', id: 'current' }
    Object.assign(run.row, { cliSessionId: undefined, remote: { host: 'mini', conversation } })
    run.hand(LEFT)
    await pause(60)
    const sent = run.send('Chat', WORDS)
    setTimeout(() => { conversation.id = 'another' }, 340)
    await expect(sent).rejects.toMatchObject(inUse)
    expect(run.writes).toEqual([])
})

for (const by of ['its turn', 'Send now']) {
    test(`T1883 a waiting message does not follow to a conversation opened as ${by} was waited for`, async () => {
        const run = session()
        const chat = chatOf(run, (_, { received }) => {
            // the key came just before
            run.hand(LEFT)
            received.at = performance.now()
            setTimeout(() => { run.row.cliSessionId = 'another' }, 340)
        })
        const end = await twoWait(run, chat)
        if (by === 'its turn') end()
        else {
            expect(await chat.sendQueuedNow(ID, (await chat.getConversation(ID)).queued[0].id)).toMatchObject({ status: 'rejected' })
            end()
        }
        await settle()
        expect(run.writes).toEqual([])
        expect((await seen(chat)).unsent).toEqual(['first: conversation_changed', 'second: conversation_changed'])
        chat.unsubscribe(ID)
    })
}

test('T1883 waiting messages stay behind a window and go once it is closed', async () => {
    const run = session()
    const chat = chatOf(run, (time) => { if (time === 1) run.show(window) })
    ;(await twoWait(run, chat))()
    await settle()
    expect(await seen(chat)).toEqual({ queued: ['first', 'second'], unsent: [], why: [] })
    expect((await chat.getConversation(ID)).queueHeld).toMatchObject({ reason: 'no_input_line' })
    expect(run.writes).toEqual([])
    run.show(idle())
    await settle()
    expect(texts(run)).toEqual(['first', 'second'])
    chat.unsubscribe(ID)
})

test('T1883 a waiting message whose Enter was withheld says so', async () => {
    const run = session((step, { hand }) => { if (step === 'typed') hand(PRESS) })
    const chat = chatOf(run, () => {})
    ;(await twoWait(run, chat))()
    await settle(16)
    const { unsent, why } = await seen(chat)
    expect(unsent[0]).toBe('first: not_known')
    expect(why[0]).toContain('Enter was not pressed')
    expect(run.writes).toEqual(['first'])
    chat.unsubscribe(ID)
})

for (const late of [0, 400, 850]) {
    test(`T1883 the Chat sends once right after the key that closed the window, ${late}ms late on the screen`, async () => {
        const run = session()
        const chat = chatOf(run, () => {})
        run.show(window)
        await run.mirror.flush(ID)
        run.hand('\x1b')
        setTimeout(() => run.show(idle()), late)
        expect(await chat.send(ID, WORDS)).toEqual({ status: 'sent' })
        expect(run.writes).toEqual([WORDS, '\r'])
    })
}

test('T1881 a click that opens nothing delays the text and does not stop it', async () => {
    const run = session()
    run.hand(PRESS)
    run.hand(RELEASE)
    const start = Date.now()
    expect(await run.send('Chat', WORDS)).toBe(true)
    expect(Date.now() - start).toBeLessThan(5_000)
    expect(run.writes).toEqual([WORDS, '\r'])
})

test('T1881 keys and forced text still reach a window that was open when they were sent', async () => {
    const run = session()
    run.show(window)
    await run.api.sendInput(ID, { keys: ['escape'], client: 't1881' })
    expect(run.writes).toEqual(['\x1b'])
    run.show(window)
    await run.api.sendInput(ID, { text: 'mod', submit: false, force: true, client: 't1881' })
    expect(run.writes).toEqual(['\x1b', 'mod'])
    run.show(window)
    await expect(run.api.sendInput(ID, { text: '!ls', force: true, client: 't1881' })).rejects.toMatchObject(refused)
    expect(run.writes).toHaveLength(2)
})

test('T1881 a key that follows unsent text is withheld from a new window', async () => {
    const run = session((step, { show }) => { if (step === 'typed') show(window) })
    await expect(run.api.sendInput(ID, { text: WORDS, submit: false, keys: ['enter'], client: 't1881' })).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual([WORDS])
})

test('T1881 an OpenCode without a name yet is read the same way', async () => {
    const run = session(undefined, '')
    run.show(window)
    await expect(run.send('API', WORDS)).rejects.toMatchObject(refused)
    expect(run.writes).toEqual([])
})

for (const agent of ['claude', 'codex']) {
    test(`T1881 ${agent} is not held back by the mouse`, async () => {
        const run = session((step, { hand }) => { if (step === 'typed') hand(PRESS) }, agent)
        await run.send('API', WORDS).catch(() => undefined)
        expect(run.writes.slice(0, 2)).toEqual([WORDS, '\r'])
    })
}

test('T1881 the Chat keeps the words, a waiting message stays and a notice comes back later', async () => {
    const { mirror, show } = screen()
    const typed: string[] = []
    const chat = new ConversationService({
        reader: { read: () => null, forget: () => {}, locate: () => null }, mirror, session: () => ({ cliToolName: 'opencode', cliSessionId: 'current' }),
        hasTerminal: () => true, hookRunning: () => false, hasAgent: async () => '42', write: () => {}, listCommands: () => [],
        type: async (_id: string, text: string) => {
            if (mirror.opencodeWindow(ID)) throw Object.assign(new Error('window'), { code: 'awaiting_input', details: { written: false, windowOpen: true } })
            typed.push(text)
            return true
        }
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    show(window)
    const sent = await chat.send(ID, WORDS)
    expect(sent).toMatchObject({ status: 'rejected', reason: 'no_input_line' })
    expect(JSON.stringify(sent)).toContain('Nothing was typed')
    expect(await chat.deliverNotice(ID, WORDS, 0)).toMatchObject({ status: 'waiting' })
    expect(typed).toEqual([])
    show(idle())
    expect(await chat.send(ID, WORDS)).toEqual({ status: 'sent' })
    expect(typed).toEqual([WORDS])
})
