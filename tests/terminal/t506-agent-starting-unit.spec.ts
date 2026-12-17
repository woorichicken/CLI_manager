import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T506 — found-defects «sent before the restored agent is up» (fb-1217-chat W1): after an app restart the Chat shows
 * the turns from the transcript at once while the terminal's agent is still starting. Sent then, the text went to the
 * shell (refused as «not running … start it in the terminal», wrong while the app itself starts it) or reached a
 * program whose terminal still read lines, so Enter became a line break and the words stayed. Now: the shell in front
 * of a session with a conversation to resume says it is starting; an agent that started under 20 s ago and shows no
 * input line yet is refused as starting, and one with no input line at any age as unreadable (no wait at all — the
 * person opens the Terminal) — the Chat keeps the words either way. Real Claude 2.1.351 typed to at 0.3 s took the prompt (recorded 2026-12-17): the refusal costs one resend there.
 */

const COLS = 100
const RULE = '─'.repeat(COLS - 3)
const BANNER = [' ▐▛███▛█   Claude Code v2.1.351', '▝▜██████▀  Opus 5.5 with high effort', ' ▝▝   ▝▝   /tmp/fixture/work', '']
const BOX = [RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']

async function chat(options: { rows: string[]; front: string | null; age: number | null; agent?: string; conversation?: string; shellAge?: number | null }) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', 's1', COLS, 30)
    const show = async (rows: string[]): Promise<void> => {
        events.emit('output', 's1', `\x1b[2J\x1b[H${rows.join('\r\n')}`)
        await mirror.flush('s1')
    }
    await show(options.rows)
    const typed: string[] = []
    const changes: number[] = []
    const state = { front: options.front, age: options.age }
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: options.conversation, cliToolName: options.agent ?? 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, text) => (typed.push(text), true),
        agentProcess: async () => state.front,
        agentAgeSeconds: async () => state.age,
        shellAgeSeconds: async () => options.shellAge ?? null,
        onChange: (_id, revision) => void changes.push(revision)
    })
    return { service, typed, show, state, changes }
}

test.describe('T506 a Chat message sent before the restored agent is up', () => {
    test('the shell, just started, in front of a session to resume: refused as starting, nothing typed', async () => {
        const { service, typed } = await chat({ rows: ['Restored from previous session', '$ '], front: null, age: null, conversation: 'c-1', shellAge: 3 })
        const result = await service.send('s1', 'continue please')
        expect(result).toMatchObject({ status: 'rejected', reason: 'no_agent' })
        expect(result.status === 'rejected' && result.message).toContain('still starting')
        expect(typed).toEqual([])
    })

    test('no conversation, or an agent the person quit long ago (shell older than 20 s): the plain «not running»', async () => {
        const fresh = await chat({ rows: ['$ '], front: null, age: null, shellAge: 2 })
        const none = await fresh.service.send('s1', 'hello')
        expect(none.status === 'rejected' && none.message).toContain('Start it in the terminal first')
        const quit = await chat({ rows: ['$ '], front: null, age: null, conversation: 'c-1', shellAge: 3600 })
        const ended = await quit.service.send('s1', 'hello')
        expect(ended.status === 'rejected' && ended.message).toContain('Start it in the terminal first')
        const unknown = await chat({ rows: ['$ '], front: null, age: null, conversation: 'c-1', shellAge: null })
        const unread = await unknown.service.send('s1', 'hello')
        expect(unread.status === 'rejected' && unread.message).toContain('Start it in the terminal first')
    })

    test('Claude started 2 s ago, its box not drawn yet: refused as starting, nothing typed; once the box shows it goes', async () => {
        const { service, typed, show } = await chat({ rows: BANNER, front: '4242', age: 2, conversation: 'c-1' })
        expect(await service.send('s1', 'continue please')).toMatchObject({ status: 'rejected', reason: 'agent_starting' })
        expect(typed).toEqual([])
        await show([...BANNER, ...BOX])
        expect(await service.send('s1', 'continue please')).toEqual({ status: 'sent' })
        expect(typed).toEqual(['continue please'])
    })

    test('no input line on screen and the agent older than 20 s (a slow start, an unread layout): refused anyway, nothing typed, the words kept', async () => {
        const { service, typed, show } = await chat({ rows: BANNER, front: '4242', age: 25 })
        const late = await service.send('s1', 'hello')
        expect(late).toMatchObject({ status: 'rejected', reason: 'no_input_line' })
        expect(late.status === 'rejected' && late.message).toContain('Open the Terminal')
        expect(typed).toEqual([])
        await show([...BANNER, ...BOX])
        expect(await service.send('s1', 'hello')).toEqual({ status: 'sent' })
        expect(typed).toEqual(['hello'])
    })

    test('age unknown (ps failed) and no input line: refused, nothing typed', async () => {
        const { service, typed } = await chat({ rows: BANNER, front: '4242', age: null })
        expect(await service.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'no_input_line' })
        expect(typed).toEqual([])
    })

    test('Codex started 1 s ago with no `›` composer yet: starting; with its composer it goes', async () => {
        const { service, typed, show } = await chat({ rows: ['>_ OpenAI Codex (v0.178.0)'], front: '77', age: 1, agent: 'codex' })
        expect(await service.send('s1', 'first words')).toMatchObject({ status: 'rejected', reason: 'agent_starting' })
        expect(typed).toEqual([])
        await show(['>_ OpenAI Codex (v0.178.0)', '', RULE, `› \x1b[2mAsk Codex to do anything\x1b[22m`, RULE])
        expect(await service.send('s1', 'first words')).toEqual({ status: 'sent' })
        expect(typed).toEqual(['first words'])
    })

    test('a queue held for no input line keeps its notice still across polls: told once, not cleared and set each round', async () => {
        const { service, typed, show, changes } = await chat({ rows: [...BANNER, '✻ Working… (3s · ↓ 40 tokens)', ...BOX], front: '4242', age: 30 })
        service.subscribe('s1')
        expect(await service.send('s1', 'next step')).toEqual({ status: 'queued' })
        await show(BANNER)
        const poll = (): Promise<void> => (service as unknown as { pollRound(): Promise<void> }).pollRound()
        const realNow = Date.now
        let skew = 0
        Date.now = () => realNow() + skew
        try {
            skew += 5_000
            await poll()
            expect((await service.getConversation('s1')).queueHeld).toMatchObject({ reason: 'no_input_line' })
            const told = changes.length
            for (let round = 0; round < 4; round++) {
                skew += 1_000
                await poll()
            }
            expect(changes.length).toBe(told)
            expect(typed).toEqual([])
        } finally {
            Date.now = realNow
        }
    })

    test('a send while a draft move holds the lane waits for it, then goes — not queued behind a turn that is not running', async () => {
        const { service, typed } = await chat({ rows: [...BANNER, ...BOX], front: '4242', age: 30 })
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        const held = (service as unknown as { inLane(id: string, work: () => Promise<void>): Promise<void> }).inLane('s1', () => gate)
        const sending = service.send('s1', 'right after the move')
        await new Promise((resolve) => setTimeout(resolve, 50))
        release()
        await held
        expect(await sending).toEqual({ status: 'sent' })
        expect(typed).toEqual(['right after the move'])
    })
})
