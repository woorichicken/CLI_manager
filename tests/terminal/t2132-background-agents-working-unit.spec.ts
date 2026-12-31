import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { screenShowsRunningAgents } from '../../src/main/screenLines'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import type { AgentStatusUpdate, SessionScreenStatus, SessionScreenStatusMessage } from '../../src/shared/types'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { UnseenDone } from '../../src/main/UnseenDone'
import { YourTurnStore } from '../../src/main/YourTurnStore'
import type { TurnEnd } from '../../src/main/ConversationService'
import { gunzipSync } from 'zlib'

/**
 * T2132 — a session whose turn ended while its subagents still run showed the green «finished» mark. It is drawn at work
 * now, and only drawn: every order here runs on a second poller that cannot see subagents, and both must send the same
 * changes, which «Your turn», the unseen marks and the phone's alerts go by.
 *
 * The screens in fixtures/claude-358 are Claude Code 2.1.358's own, recorded against a local stand-in for the model.
 */
const FIXTURES = join(__dirname, 'fixtures')
const screen = (name: string): string[] => readFileSync(join(FIXTURES, `${name}.txt`), 'utf8').trimEnd().split('\n')
const recorded = (name: string): string[] => screen(`claude-358/${name}`)
const WORKING = recorded('working-120')
const FINISHED = recorded('finished-40')

let dir = ''
const realNow = Date.now
const kept = { log: process.env.CLIMANAGER_PHONE_PUSH_LOG, userData: process.env.CLIMANGER_TEST_USERDATA }
test.beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 't2132-'))
    process.env.CLIMANAGER_PHONE_PUSH_LOG = join(dir, 'push.log')
    process.env.CLIMANGER_TEST_USERDATA = dir
})
test.afterEach(() => {
    Date.now = realNow
    for (const [name, value] of [['CLIMANAGER_PHONE_PUSH_LOG', kept.log], ['CLIMANGER_TEST_USERDATA', kept.userData]] as const) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
    rmSync(dir, { recursive: true, force: true })
})

interface World { error: string | null; hook: AgentStatusUpdate | null; turnDone?: TurnEnd }

function session(options: { cols?: number; rows?: number } = {}) {
    let now = 1_800_000_000_000
    // the mirror stamps output by it
    Date.now = () => now
    const world: World = { error: null, hook: null }
    const size = { cols: options.cols ?? 120, rows: options.rows ?? 40 }
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => size, hasTerminal: () => true } as never)
    events.emit('created', 's', size.cols, size.rows)
    let inFront = (): Promise<boolean> => Promise.resolve(true)
    let there = false

    const side = (name: string, seesAgents: boolean) => {
        const log = join(dir, `${name}.log`)
        const push = new PhonePush({
            keysFile: join(dir, `${name}-keys.json`), subscriptionsFile: join(dir, `${name}-subscriptions.json`),
            macInUse: () => false, session: () => ({ name: 'Lead', agent: true }), now: () => now
        })
        push.subscribe({ endpoint: 'https://push.example/t2132', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }, 'tailscale:o')
        const yourTurn = new YourTurnStore(join(dir, `${name}-your-turn.json`))
        const messages: SessionScreenStatusMessage[] = []
        const poller = new SessionScreenStatusPoller({
            mirror: new Proxy(mirror, { get: (target, key) => {
                if (key === 'showsRunningAgents' && !seesAgents) return undefined
                const value = Reflect.get(target, key) as unknown
                return typeof value === 'function' ? value.bind(target) : value
            } }),
            hookStatus: () => world.hook, lastTurnError: () => world.error, lastTurnDone: () => world.turnDone,
            ...(seesAgents ? { claudeInFront: () => inFront(), agentsRunThere: () => there } : {}), unseenDone: new UnseenDone(() => false),
            publish: (message) => {
                messages.push(structuredClone(message))
                process.env.CLIMANAGER_PHONE_PUSH_LOG = log
                yourTurn.note(message.changes)
                push.onStatus(message.changes)
            },
            now: () => now
        })
        const changes = (): SessionScreenStatus[][] => messages.map((message) => message.changes).filter((list) => list.length > 0)
        const alerts = (): string[] => {
            try {
                return readFileSync(log, 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { payload: { title: string } }).payload.title)
            } catch { return [] }
        }
        return { poller, messages, changes, alerts, told: () => ({ changes: changes(), alerts: alerts(), yourTurn: yourTurn.list() }) }
    }
    const drawn = side('drawn', true)
    const plain = side('plain', false)
    const states: string[] = []
    const judged: string[] = []
    /** As a window hears it. */
    const marked = (): boolean => {
        const last = drawn.messages.findLast((message) => message.agentsRun || message.reset)
        return last?.agentsRun?.includes('s') ?? false
    }
    /** The seconds that passed, which a clock that is set back does not take away. */
    let uptime = 0
    const look = (): void => {
        // only while the pollers look: Playwright ends a test by the same clock
        Object.defineProperty(performance, 'now', { configurable: true, value: () => uptime })
        try {
            drawn.poller.tick()
            plain.poller.tick()
        } finally {
            delete (performance as { now?: unknown }).now
        }
        judged.push(drawn.poller.snapshot().changes[0]?.state ?? 'idle')
        states.push(marked() && /^(idle|done)$/.test(judged.at(-1)!) ? 'working' : judged.at(-1)!)
    }
    const pass = async (seconds: number): Promise<string> => {
        for (let second = 0; second < seconds; second++) {
            now += 1000
            uptime += 1000
            await mirror.flush('s')
            look()
        }
        return states.at(-1)!
    }
    return {
        world, states, judged,
        messages: drawn.messages,
        poller: drawn.poller,
        marked,
        alerts: drawn.alerts,
        /** What everything that decides by the state got, beside what it gets where no subagent is seen. */
        same: (): void => expect(drawn.told()).toEqual(plain.told()),
        bothPollers: (act: (poller: SessionScreenStatusPoller) => void): void => { act(drawn.poller); act(plain.poller) },
        /** The cursor goes where Claude Code keeps it, after the box's `❯`, unless a row is named: then to its start. */
        show: async (rows: string[], seconds = 1, cursorRow?: number): Promise<string> => {
            const box = rows.findLastIndex((row, at) => /^[❯!]/.test(row) && /^─{8}/.test(rows[at - 1] ?? ''))
            events.emit('output', 's', `\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[${(cursorRow ?? box) + 1};${cursorRow === undefined ? 3 : 1}H`)
            return pass(seconds)
        },
        front: (answer: () => Promise<boolean>): void => { inFront = answer },
        there: (says: boolean): void => { there = says },
        moveClock: (seconds: number): void => { now += seconds * 1000 },
        look,
        quiet: pass,
        end: (): void => { events.emit('exited', 's') },
        close: (): void => mirror.detach('s'),
        create: (): void => { events.emit('created', 's', size.cols, size.rows) },
        print: (text: string, seconds = 1): Promise<string> => {
            events.emit('output', 's', text)
            return pass(seconds)
        },
        at: (ms: number): void => { now = 1_800_000_000_000 + ms },
        now: () => now
    }
}

const GONE = (): Promise<boolean> => Promise.resolve(false)
const HERE = (): Promise<boolean> => Promise.resolve(true)
const WAITING = recorded('agents-wait-120')

test('T2132 drawn at work until the last of three subagents ends, then as judged all along', async () => {
    const s = session()
    await s.show(WORKING, 6)
    await s.show(WAITING, 2)
    expect(s.judged.at(-1)).toBe('done')
    s.states.length = 0
    await s.show(WAITING, 70)
    expect(new Set(s.states)).toEqual(new Set(['working']))
    expect(await s.show(FINISHED)).toBe('done')
    // the turn's end is told when the turn ends, as before
    expect(s.alerts()).toEqual(['Lead finished'])
    s.same()
})

for (const [what, name] of [
    ['in a 40-column pane, where the row wraps and there is no panel', 'claude-358/agents-wait-40'],
    ['in a low pane, whose panel names no subagent', 'claude-358/agents-wait-low'],
    ['under a key hint', 'claude-358/stop-hint-120'],
    ['with the command menu open', 'claude-358/agents-wait-menu-120'],
    ['in shell mode', 'claude-358/agents-wait-shell-mode-120'],
    ['after one of two was stopped', 'claude-358/one-stopped-120'],
    ['in Claude Code 2.1.345', 'claude-345/background-wait']
] as const) {
    test(`T2132 drawn at work ${what}`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        expect(await s.show(screen(name), 3)).toBe('working')
        s.same()
    })
}

for (const [what, name] of [
    ['only a shell is left', 'shell-only-120'],
    ['the subagents were stopped and stay listed', 'stopped-120'],
    ['the answer quotes a waiting screen', 'quoted-120'],
    ['Claude Code was killed while they ran', 'killed-100']
] as const) {
    test(`T2132 finished as before when ${what}`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        expect(await s.show(recorded(name), 3)).toBe('done')
        s.same()
    })
}

test('T2132 drawn at work in a pane so low that the waiting row is the only one over the box', async () => {
    const s = session()
    await s.show(WORKING, 6)
    const rows = recorded('agents-wait-low')
    expect(await s.show(rows.slice(rows.findIndex((row) => row.startsWith('✻ Waiting'))), 3)).toBe('working')
})

test('T2132 drawn at work while snow falls on the panel, and while a person moves through it', async () => {
    const s = session()
    await s.show(WORKING, 6)
    const rows = recorded('agents-wait-menu-120')
    const snowed = (flake: string): string[] => rows.map((row) => (/^. ◯ /.test(row) ? flake + row.slice(1).replace(/ {6}/, `  ${flake}   `) : row))
    await s.show(snowed('*'), 2)
    expect(s.states.at(-1)).toBe('working')
    expect(await s.show(snowed('⠂'))).toBe('working')
    const agent = WAITING.findIndex((row) => row.startsWith('  ◯ '))
    expect(await s.show(WAITING.map((row, at) => (at === agent ? `❯ ${row.slice(2)}` : row)), 3, agent)).toBe('working')
    s.same()
})

for (const flake of ['*', '✻', '⠂']) {
    test(`T2132 the dot stays while a flake (${flake}) comes and goes in the first cell of the wrapped row`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        const rows = recorded('agents-wait-40')
        const snowed = rows.map((row) => (row === '  finish' ? `${flake} finish` : row))
        expect(snowed).not.toEqual(rows)
        await s.show(rows, 2)
        s.states.length = 0
        for (let time = 0; time < 40; time++) await s.show(time % 2 ? rows : snowed, 2)
        expect(new Set(s.states)).toEqual(new Set(['working']))
        s.same()
    })
}

test('T2132 the dot does not flicker through a whole recorded wait of Claude Code 2.1.345, looked at from any instant', async () => {
    const lines = gunzipSync(readFileSync(join(FIXTURES, 'claude-345', 'background-wait.jsonl.gz'))).toString('utf8').trim().split('\n')
    const { cols, rows } = JSON.parse(lines[0]) as { cols: number; rows: number }
    const chunks = lines.slice(1).map((line) => JSON.parse(line) as { t: number; b: string })
    for (const offset of [0, 150, 300, 450, 600, 750, 900]) {
        const s = session({ cols, rows })
        let next = 0
        const seen: string[] = []
        for (let t = offset; t <= 21_500; t += 1000) {
            for (; next < chunks.length && chunks[next].t <= t; next++) {
                s.at(chunks[next].t)
                await s.print(Buffer.from(chunks[next].b, 'base64').toString('utf8'), 0)
            }
            s.at(t - 1000)
            seen.push(await s.print('', 1))
        }
        // from the prompt on: nothing but work, and nothing taken back
        const work = seen.slice(seen.indexOf('working'))
        expect(work.length, `offset ${offset}`).toBeGreaterThan(8)
        expect(work.map((state, second) => (state === 'working' ? '' : `${second}: ${state}`)).filter(Boolean), `offset ${offset}`).toEqual([])
        s.same()
    }
})

test('T2132 a resting teammate left in the panel is no running subagent', async () => {
    const s = session()
    await s.show(WORKING, 6)
    const others = recorded('stopped-120').filter((row) => !row.includes('◯'))
    const resting = '  ◯ peer  Run isolated fixture teammate'.padEnd(94) + 'idle'
    expect(await s.show([...others, resting], 2)).toBe('done')
    expect(await s.show([...others, resting, resting.replace('idle', ' 10s')], 7)).toBe('working')
    s.same()
})

for (const name of ['agents-question-120', 'agents-permission-120']) {
    test(`T2132 a question goes first while subagents run: ${name}`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        await s.show(WAITING, 66)
        expect(await s.show(recorded(name))).toBe('waiting')
        expect(s.alerts()).toEqual(['Lead finished', 'Lead needs you'])
        s.same()
    })
}

test('T2132 a turn that ended on an API error stays red while subagents run', async () => {
    const s = session()
    s.world.error = 'Connection dropped'
    await s.show(WORKING, 6)
    expect(await s.show(WAITING, 8)).toBe('error')
    s.same()
})

for (const [shell, prompt] of [['bash', 'bash-3.2$ '], ['a prompt drawn over the row', '\r❯ '], ['a prompt after an empty line', 'Killed: 9\r\n\r\nwork\r\n> ']] as const) {
    test(`T2132 the mark goes when Claude Code died and left its screen: ${shell}`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        expect(await s.show(WAITING, 70)).toBe('working')
        s.front(GONE)
        expect(await s.print(prompt, 7)).toBe('done')
        expect(await s.print('ls', 70)).toBe('done')
        s.same()
    })
}

for (const [what, answer] of [
    ['cannot be asked', GONE],
    ['fails to answer', () => Promise.reject(new Error('ps'))],
    ['never answers', () => new Promise<boolean>(() => {})]
] as const) {
    test(`T2132 finished as before when the terminal ${what}`, async () => {
        const s = session()
        s.front(answer)
        await s.show(WORKING, 6)
        await s.show(WAITING, 70)
        expect(new Set(s.states.slice(6))).toEqual(new Set(['done']))
        s.same()
    })
}

test('T2132 the mark goes with a session that closes, ends, or starts again on its old screen', async () => {
    const s = session()
    await s.show(WORKING, 6)
    expect(await s.show(WAITING, 8)).toBe('working')
    s.end()
    expect(await s.print('', 1)).toBe('idle')
    expect(s.marked()).toBe(false)
    s.front(GONE)
    s.create()
    expect(await s.print('', 20)).not.toBe('working')
    expect(s.states.slice(-21)).not.toContain('working')
    s.same()

    const closed = session()
    await closed.show(WORKING, 6)
    await closed.show(WAITING, 8)
    closed.close()
    closed.look()
    expect(closed.marked()).toBe(false)
    expect(closed.messages.at(-1)).toMatchObject({ changes: [{ sessionId: 's', state: 'idle' }], agentsRun: [] })
})

for (const back of [3, 20, 3600]) {
    test(`T2132 no mark is left when the agents ended while the clock was ${back} seconds back, once it has caught up`, async () => {
        const s = session()
        await s.show(WORKING, 6)
        for (let second = 0; second < 8; second++) await s.show(WAITING)
        expect(s.states.at(-1)).toBe('working')
        s.moveClock(-back)
        await s.quiet(1)
        await s.show(FINISHED, 2)
        expect(await s.quiet(back + 60)).toBe('done')
        s.same()
    })
}

test('T2132 a session that runs on another Mac goes by what that Mac says, looked at each second', async () => {
    const s = session()
    s.front(GONE)
    await s.show(WORKING, 6)
    expect(await s.show(WAITING, 3)).toBe('done')
    s.there(true)
    expect(await s.print('', 1)).toBe('working')
    s.there(false)
    expect(await s.print('', 1)).toBe('done')
    s.there(true)
    // that Mac has not heard yet that they ended
    expect(await s.show(FINISHED, 1)).toBe('done')
    s.same()
})

test('T2132 the reader off and on again: no mark while off, and the wait is seen again', async () => {
    const s = session()
    s.bothPollers((poller) => poller.start())
    await s.show(WORKING, 6)
    expect(await s.show(WAITING, 8)).toBe('working')
    s.bothPollers((poller) => poller.stop())
    expect(s.marked()).toBe(false)
    expect(s.messages.at(-1)).toEqual({ enabled: false, running: false, reset: true, changes: [] })
    s.bothPollers((poller) => poller.start())
    expect(await s.print('', 3)).toBe('working')
    s.bothPollers((poller) => poller.stop())
    s.same()
})

test('T2132 the mark travels beside the changes: said when it moves, and whole to a window that just loaded', async () => {
    const s = session()
    await s.show(WORKING, 6)
    await s.show(WAITING, 30)
    await s.show(FINISHED, 3)
    expect(s.messages.filter((message) => message.agentsRun).map((message) => [message.changes, message.agentsRun])).toEqual([[[], ['s']], [[], []]])
    await s.show(WAITING, 8)
    expect(s.poller.snapshot()).toMatchObject({ reset: true, agentsRun: ['s'] })
    expect(JSON.stringify(s.messages.map((message) => message.changes))).not.toContain('agentsRun')
})

test('T2132 the program in front is asked once in five seconds, however often the session is judged', async () => {
    const s = session()
    let asked = 0
    s.front(() => { asked++; return HERE() })
    await s.show(WORKING, 6)
    expect(asked).toBe(0)
    await s.show(WAITING)
    for (let time = 0; time < 30; time++) s.look()
    expect(asked).toBe(1)
    await s.print('', 11)
    expect(asked).toBe(3)
})

const SILENT = (at: number): TurnEnd => ({ at: new Date(at).toISOString(), noReply: true, client: 'notice' }) as TurnEnd
type Session = ReturnType<typeof session>

/** Orders in which a wait drawn into the turn itself went wrong: what is told must not know of the wait. */
const ORDERS: Record<string, (s: Session) => Promise<void>> = {
    'a notice answered without a word during the wait, then the agents stopped': async (s) => {
        await s.show(WAITING, 8)
        await s.show(WORKING, 3)
        s.world.turnDone = SILENT(s.now())
        await s.show(WAITING, 8)
        await s.show(recorded('stopped-120'), 70)
        expect(s.alerts()).toEqual(['Lead finished'])
    },
    'an API error in the wait, Claude Code killed with its screen left, the error cleared': async (s) => {
        await s.show(WAITING, 8)
        s.world.error = 'Connection dropped'
        await s.print('', 3)
        s.front(GONE)
        await s.print('bash-3.2$ ', 7)
        s.world.error = null
        await s.print('', 70)
        expect(s.judged.slice(-70)).not.toContain('working')
    },
    'the terminal program ends during the wait': async (s) => {
        await s.show(WAITING, 8)
        s.end()
        await s.print('', 70)
    },
    'ended and started again between two looks, Claude Code in front': async (s) => {
        await s.show(WAITING, 8)
        s.end()
        s.create()
        await s.print('', 70)
        await s.show(WORKING, 8)
        await s.show(WAITING, 8)
    },
    'the wait drawn, ended and started again before xterm parsed it': async (s) => {
        void s.show(WAITING, 0)
        s.end()
        s.look()
        s.create()
        s.look()
        await s.print('', 20)
        await s.show([], 8)
    },
    'a hook that says running on the screen that was left': async (s) => {
        await s.show(WAITING, 8)
        s.end()
        await s.print('', 1)
        s.world.hook = { terminalId: 's', status: 'running', source: 'hook', at: s.now() }
        s.create()
        await s.print('\x1b[?1004h', 20)
    },
    'the wait again and again, the rows gone for longer each time': async (s) => {
        for (let time = 1; time < 12; time++) {
            await s.show(WAITING, 5)
            await s.show(FINISHED, time)
        }
        await s.show(WORKING, 70)
        await s.show(WAITING, 8)
    },
    'a question asked and answered during the wait': async (s) => {
        await s.show(WAITING, 8)
        await s.show(recorded('agents-question-120'), 3)
        await s.show(WAITING, 8)
        await s.show(FINISHED, 8)
    },
    'the clock set back an hour, then forward eight': async (s) => {
        await s.show(WAITING, 8)
        s.moveClock(-3600)
        expect(await s.show(WAITING, 8)).toBe('working')
        s.moveClock(8 * 3600)
        expect(await s.show(WAITING, 8)).toBe('working')
        await s.show(FINISHED, 8)
    }
}
for (const [order, play] of Object.entries(ORDERS)) {
    test(`T2132 told what it was told before: ${order}`, async () => {
        const s = session()
        await s.show(WORKING, 8)
        await play(s)
        s.same()
    })
}

test('T2132 forty resting sessions are not read again until something is drawn there', async () => {
    let now = 1_800_000_000_000
    Date.now = () => now
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 120, rows: 40 }), hasTerminal: () => true } as never)
    const ids = Array.from({ length: 40 }, (_, at) => `s${at}`)
    for (const id of ids) {
        events.emit('created', id, 120, 40)
        events.emit('output', id, `\x1b[2J\x1b[H${WAITING.join('\r\n')}`)
        await mirror.flush(id)
    }
    const read: string[] = []
    const screenOf = mirror.screen.bind(mirror)
    mirror.screen = (id) => {
        read.push(id)
        return screenOf(id)
    }
    const poller = new SessionScreenStatusPoller({ mirror, hookStatus: () => null, claudeInFront: HERE, publish: () => undefined, now: () => now })
    const second = async (): Promise<string[]> => {
        now += 1000
        await Promise.resolve()
        read.length = 0
        poller.tick()
        return [...new Set(read)]
    }
    expect((await second()).length).toBe(40)
    await second()
    for (let quiet = 0; quiet < 5; quiet++) expect(await second()).toEqual([])
    expect(ids.every((id) => poller.agentsRun(id))).toBe(true)

    events.emit('output', 's7', `\x1b[2J\x1b[H${FINISHED.join('\r\n')}`)
    await mirror.flush('s7')
    expect(await second()).toEqual(['s7'])
    expect(poller.agentsRun('s7')).toBe(false)
    events.emit('resized', 's8', 100, 40)
    expect(await second()).toContain('s8')
})

test('T2132 what is kept of a screen follows it when it is cleared, laid down again or not yet read to its end', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 120, rows: 40 }), hasTerminal: () => true } as never)
    events.emit('created', 's', 120, 40)
    const print = (rows: string[]): void => { events.emit('output', 's', `\x1b[2J\x1b[H${rows.join('\r\n')}`) }
    const runs = (): boolean => {
        const kept = mirror.showsRunningAgents('s')
        expect(kept).toBe(screenShowsRunningAgents(mirror.screen('s')))
        return kept
    }
    print(WAITING)
    runs()
    await mirror.flush('s')
    expect(runs()).toBe(true)
    print(FINISHED)
    runs()
    await mirror.flush('s')
    expect(runs()).toBe(false)
    const taken = mirror.adopt('s', { cols: 120, rows: 40 }, WAITING.join('\r\n'))
    runs()
    await taken
    expect(runs()).toBe(true)
    events.emit('created', 's', 120, 40)
    expect(runs()).toBe(true)
    events.emit('resized', 's', 24, 40)
    runs()
    events.emit('resized', 's', 120, 40)
    runs()
    mirror.clear('s')
    expect(runs()).toBe(false)
    mirror.detach('s')
    expect(mirror.showsRunningAgents('s')).toBe(false)
})
