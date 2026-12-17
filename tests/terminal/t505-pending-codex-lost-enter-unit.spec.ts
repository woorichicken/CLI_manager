import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T505 — fb-1217-chat (W3 measured on this Mac, T521 Codex): a Chat message to a Codex that has not written its
 * first rollout yet — the session stores no cliToolName, and the Chat takes it for Codex («agent pending») — stayed
 * in Codex's `›` composer with «0 in · 0 out», while the send reported success. The send's check that Enter went
 * through read the box the stored tool name names: none, so Claude's box, which Codex has not — «gone», and the lost
 * Enter was never pressed again (T305 had fixed this only for a stored `codex`). The composer as W3's screen showed it:
 * a bare `›` row with no rules (with rules Claude's box reader happens to read it). It drops the first Enter, as
 * `chat-mock --drop-enters 1` does; what counts is how many prompts it took.
 */

const SESSION = 's-pending-codex'
const COLS = 100
const RULE = '─'.repeat(COLS - 3)
const DIM = (text: string): string => `\x1b[2m${text}\x1b[22m`

function codexComposer(dropEnters: number, boxed = false) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', SESSION, COLS, 30)
    let draft = ''
    let dropped = 0
    const prompts: string[] = []
    const draw = (): void => {
        const history = prompts.flatMap((prompt) => [DIM(`› ${prompt}`), '', `• ANSWER[${prompts.indexOf(prompt) + 1}]`, ''])
        const box = draft ? `› ${draft}` : `› ${DIM('Ask Codex to do anything')}`
        const composer = boxed ? [RULE, box, RULE] : [box]
        events.emit('output', SESSION, `\x1b[2J\x1b[H${[...history, ...composer, DIM('  GPT-6.3-Astra low · Context 100% left · 0 in · 0 out')].join('\r\n')}\x1b[${history.length + (boxed ? 2 : 1)};${3 + draft.length}H`)
    }
    draw()
    const writes: string[] = []
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: (id: string) => id === SESSION,
        writeInput: (_id: string, data: string) => {
            writes.push(data)
            if (data === '\r') {
                if (dropped < dropEnters) dropped += 1
                else if (draft) {
                    prompts.push(draft)
                    draft = ''
                }
            } else draft += data
            draw()
        }
    })
    return { mirror, terminals, prompts, writes }
}

function api(mirror: TerminalMirror, terminals: unknown, pending: boolean): ControlApiService {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: SESSION, name: 'Codex', cwd: '/work/w1' }] }]
    }
    const quiet = new Proxy({}, { get: () => () => false })
    return new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        pendingAgent: (id: string) => (pending && id === SESSION ? 'codex' : undefined)
    } as unknown as ControlApiDeps)
}

test.describe('T505 a Chat message to a Codex awaiting its first message goes once', () => {
    test('the first Enter is lost: pressed again, one prompt taken, the send succeeds', async () => {
        const { mirror, terminals, prompts, writes } = codexComposer(1)
        const service = api(mirror, terminals, true)
        const chat = new ConversationService({
            session: () => ({ cwd: '/work/w1', cliSessionId: undefined, cliToolName: 'codex' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: (id, text, allowed) => service.typeForChat(id, text, allowed),
            onChange: () => undefined
        })
        expect(await chat.send(SESSION, 'What is 17 times 3?')).toEqual({ status: 'sent' })
        expect(prompts).toEqual(['What is 17 times 3?'])
        expect(writes.filter((data) => data === '\r').length).toBe(2)
        await mirror.flush(SESSION)
        expect(mirror.codexInput(SESSION)?.typed).toBe('')
    })

    test('an Enter that goes through is not pressed twice: one prompt, one Enter', async () => {
        const { mirror, terminals, prompts, writes } = codexComposer(0)
        const service = api(mirror, terminals, true)
        expect(await service.typeForChat(SESSION, 'Reply with ALPHA-51.')).toBe(true)
        expect(prompts).toEqual(['Reply with ALPHA-51.'])
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('every Enter lost: reported not sent, the text still in the composer, never typed twice', async () => {
        const { mirror, terminals, prompts, writes } = codexComposer(99)
        const service = api(mirror, terminals, true)
        expect(await service.typeForChat(SESSION, 'never taken')).toBe(false)
        expect(prompts).toEqual([])
        expect(writes.filter((data) => data !== '\r')).toEqual(['never taken'])
        await mirror.flush(SESSION)
        expect(mirror.codexInput(SESSION)?.typed).toBe('never taken')
    })

    test('the boxed composer (0.178 with rules) reads the same', async () => {
        const { mirror, terminals, prompts, writes } = codexComposer(1, true)
        expect(await api(mirror, terminals, true).typeForChat(SESSION, 'boxed draft')).toBe(true)
        expect(prompts).toEqual(['boxed draft'])
        expect(writes.filter((data) => data === '\r').length).toBe(2)
    })
})
