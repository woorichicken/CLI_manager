import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

/**
 * T508 — fb-1217-chat W1 (lead's review of fb134ed3): after the Enter the send asks whether the prompt left the
 * agent's box. A box that could not be read at all (none on screen) counted as «it went» — a Claude whose screen went
 * blank or unrecognised reported a send that never happened. Now, for an agent whose box this app reads, no box is
 * «went» only when the screen moved on (a turn working, a question, a `/` command's panel); otherwise the send is
 * reported not submitted and Enter is not pressed into the unread screen again.
 */

const SESSION = 's-claude'
const COLS = 100
const RULE = '─'.repeat(COLS - 3)
const BANNER = [' ▐▛███▛█   Claude Code v2.1.351', '']

function claudeScreen(afterEnter: 'box' | 'blank' | 'working' | 'panel' | 'dropped' | (() => string[])) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', SESSION, COLS, 30)
    let draft = ''
    let entered = false
    const draw = (): void => {
        let rows: string[]
        if (!entered || afterEnter === 'dropped') rows = [...BANNER, RULE, `❯ ${draft}`, RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
        else if (typeof afterEnter === 'function') rows = afterEnter()
        else if (afterEnter === 'blank') rows = ['']
        else if (afterEnter === 'panel') rows = [' Settings', '', '  Theme      Dark', '', ' Esc to close']
        else if (afterEnter === 'working') rows = [...BANNER, `❯ ${draft}`, '', '✻ Working… (1s · ↓ 12 tokens)', RULE, '❯ ', RULE, '  esc to interrupt']
        else rows = [...BANNER, `❯ ${draft}`, '', RULE, '❯ ', RULE]
        events.emit('output', SESSION, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    }
    draw()
    const writes: string[] = []
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: (id: string) => id === SESSION,
        writeInput: (_id: string, data: string) => {
            writes.push(data)
            if (data === '\r') entered = true
            else draft += data
            draw()
        }
    })
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: SESSION, name: 'Claude', cwd: '/work/w1', cliToolName: 'claude' }] }]
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps)
    const blank = (): void => void events.emit('output', SESSION, '\x1b[2J\x1b[H')
    return { service, writes, mirror, blank, draw }
}

test.describe('T508 a send whose agent box is gone from an unread screen is not counted as sent', () => {
    const tail = 'the visible end of this long message'
    const long = 'a distinct first line ' + 'hidden '.repeat(450) + tail
    const clipped = ['─── ↑ 27 more ' + '─'.repeat(70), '  the visible end of this', '  long message', RULE]

    test('a clipped prompt showing only its tail does not confirm submission or get another Enter', async () => {
        const { service, writes, mirror } = claudeScreen(() => clipped)
        expect(await service.typeForChat(SESSION, long)).toBe(false)
        expect(mirror.inputBox(SESSION)?.typed).toBe(tail)
        expect(writes).toEqual([long, '\r'])
    })

    test('a clipped tail followed by a new draft containing the old head never gets a retry', async () => {
        let rows = clipped
        const { service, writes, mirror, draw } = claudeScreen(() => rows)
        const flush = mirror.flush.bind(mirror)
        let looks = 0
        mirror.flush = async (id) => {
            if (writes.includes('\r') && ++looks === 3) {
                rows = [RULE, '❯ a distinct first line someone is editing', RULE]
                draw()
            }
            return flush(id)
        }
        expect(await service.typeForChat(SESSION, long)).toBe(false)
        expect(mirror.inputBox(SESSION)?.typed).toContain('someone is editing')
        expect(writes).toEqual([long, '\r'])
    })

    test('a clipped tail in the transcript above an empty input box confirms submission', async () => {
        const { service, writes } = claudeScreen(() => [...clipped, '', RULE, '❯ ', RULE])
        expect(await service.typeForChat(SESSION, long)).toBe(true)
        expect(writes).toEqual([long, '\r'])
    })

    for (const [how, after] of [
        ['sent from the terminal', [...BANNER, '❯ a distinct first line', '', '✻ Working… (1s · ↓ 12 tokens)', RULE, '❯ ', RULE]],
        ['cleared', [...BANNER, RULE, '❯ ', RULE]],
        ['replaced by another long draft', [clipped[0], '  the end of something else', RULE]]
    ] as const) {
        test(`a queued message showing only its tail stays «not submitted» until it is ${how}`, async () => {
            test.setTimeout(30_000)
            let rows: readonly string[] = clipped
            const { service, writes, mirror, draw } = claudeScreen(() => [...rows])
            let agentScreen = ['✻ Working… (esc to interrupt)', RULE, '❯ ', RULE]
            let outputAt = Date.now() - 20_000
            const chat = new ConversationService({
                session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
                reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
                mirror: {
                    screen: () => agentScreen, flush: (id: string) => mirror.flush(id), lastOutputAt: () => outputAt, hasExited: () => false,
                    showsAwaitingInput: () => false, inputBox: (id: string) => mirror.inputBox(id), codexInput: () => null
                },
                hasTerminal: () => true,
                writeInput: () => undefined,
                type: (id: string, text: string) => service.typeForChat(id, text),
                onChange: () => undefined,
                agentProcess: async () => '4242'
            } as unknown as ConversationServiceDeps)
            const poll = async (times: number): Promise<void> => {
                for (let i = 0; i < times; i++) {
                    outputAt += 1
                    await mirror.flush(SESSION)
                    await (chat as unknown as { pollRound(): Promise<void> }).pollRound()
                }
            }
            const unsent = async () => (await chat.getConversation(SESSION)).unsent ?? []
            chat.subscribe(SESSION)
            expect(await chat.send(SESSION, long)).toEqual({ status: 'queued' })
            agentScreen = ['', RULE, '❯ ', RULE]
            await poll(4)
            const [row] = await unsent()
            expect(row.reason).toBe('not_submitted')
            expect(await chat.sendQueuedNow(SESSION, row.id)).toMatchObject({ status: 'rejected', reason: 'input_busy' })
            expect((await unsent()).map((item) => item.reason)).toEqual(['not_submitted'])

            rows = after
            draw()
            await poll(2)
            expect((await unsent()).map((item) => item.reason)).toEqual(['left_input'])
            expect(await chat.sendQueuedNow(SESSION, row.id)).toMatchObject({ status: 'rejected', reason: 'empty' })
            expect(writes).toEqual([long, '\r'])
            chat.unsubscribe(SESSION)
        })
    }

    test('the screen goes blank after Enter: not submitted, Enter pressed once only', async () => {
        test.setTimeout(30_000)
        const { service, writes } = claudeScreen('blank')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(false)
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('the box comes back empty: sent', async () => {
        const { service, writes } = claudeScreen('box')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(true)
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('a turn working with its box: sent', async () => {
        const { service } = claudeScreen('working')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(true)
    })

    test('a `/` command opens its panel (no box): sent', async () => {
        const { service } = claudeScreen('panel')
        expect(await service.typeForChat(SESSION, '/config')).toBe(true)
    })

    test('the screen goes unread between the last look and the retry at the deadline: no second Enter', async () => {
        test.setTimeout(30_000)
        const { service, writes, mirror, blank } = claudeScreen('dropped')
        const realNow = Date.now
        let skew = 0
        Date.now = () => realNow() + skew
        const flush = mirror.flush.bind(mirror)
        let reads = 0
        let switched = false
        mirror.flush = async (id: string) => {
            const caughtUp = await flush(id)
            reads += 1
            if (!switched && writes.includes('\r') && reads >= 4) {
                switched = true
                setTimeout(() => {
                    blank()
                    skew += 10_000
                }, 40)
            }
            return caughtUp
        }
        try {
            expect(await service.typeForChat(SESSION, 'are you there')).toBe(false)
        } finally {
            Date.now = realNow
        }
        expect(switched).toBe(true)
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('the agent exited and the shell is in front (cliToolName still claude): a command is the shell\'s — sent once, at once', async () => {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
        events.emit('created', SESSION, COLS, 30)
        let line = ''
        const shown: string[] = ['Claude exited.', '$ ']
        const draw = (): void => void events.emit('output', SESSION, `\x1b[2J\x1b[H${[...shown.slice(0, -1), `$ ${line}`].join('\r\n')}`)
        draw()
        const writes: string[] = []
        const terminals = Object.assign(new EventEmitter(), {
            events: new EventEmitter(),
            hasTerminal: (id: string) => id === SESSION,
            foregroundProgram: async () => null,
            writeInput: (_id: string, data: string) => {
                writes.push(data)
                if (data === '\r') {
                    shown.splice(-1, 1, `$ ${line}`, 'hello', '$ ')
                    line = ''
                } else line += data
                draw()
            }
        })
        const data: Record<string, unknown> = {
            workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: SESSION, name: 'Claude', cwd: '/work/w1', cliToolName: 'claude' }] }]
        }
        const quiet = new Proxy({}, { get: () => () => false })
        const service = new ControlApiService({
            store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
            terminals,
            mirror,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists: quiet
        } as unknown as ControlApiDeps)
        const started = Date.now()
        expect(await service.typeForChat(SESSION, 'echo hello')).toBe(true)
        expect(Date.now() - started).toBeLessThan(2_000)
        expect(writes.filter((write) => write === '\r').length).toBe(1)
    })
})
