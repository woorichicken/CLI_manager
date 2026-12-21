import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { threadPaneWaiting } from '../../src/renderer/src/components/ChatView/chatLib'

/**
 * T720 — fb-1220 2025aa5c «the session started and the thread still says loading». Claude Code 2.1.353 started with
 * `--resume <id> --fork-session` registers its new conversation id at once and writes no file until the first message
 * (measured 2026-12-20: 25 s, no file). The thread pane kept «Starting the session…» while the child's chat read
 * `not-found`, although the child sat idle at its input box. Now the snapshot says the input line is drawn
 * (`inputShown`) and the pane shows its empty state then; a child with no agent up keeps the spinner.
 */

const COLS = 100
const RULE = '─'.repeat(COLS - 3)
const BANNER = [' ▐▛███▛█   Claude Code v2.1.353', '▝▜██████▀  Haiku 4.5', ' ▝▝   ▝▝   /tmp/fixture/work', '']
const BOX = [RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']

async function child(rows: string[], cliToolName: string | undefined) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', 'c1', COLS, 30)
    const show = async (next: string[]): Promise<void> => {
        events.emit('output', 'c1', `\x1b[2J\x1b[H${next.join('\r\n')}`)
        await mirror.flush('c1')
    }
    await show(rows)
    const changes: number[] = []
    const service = new ConversationService({
        // the fork's new id is linked from the registry; its file is not there (the reader finds nothing)
        session: () => ({ cwd: '/w', cliSessionId: cliToolName ? '00000000-0000-4000-8000-0000000fb720' : undefined, cliToolName }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async () => true,
        agentProcess: async () => (cliToolName ? '4242' : null),
        onChange: (_id, revision) => void changes.push(revision)
    })
    return { service, show, changes }
}

test.describe('T720 a thread whose forked agent is up but has no conversation file yet', () => {
    test('the forked Claude idle at its box: not-found, and the input line is shown', async () => {
        const { service } = await child([...BANNER, ...BOX], 'claude')
        const snapshot = await service.getConversation('c1')
        expect(snapshot.unavailable).toBe('not-found')
        expect(snapshot.inputShown).toBe(true)
        expect(threadPaneWaiting(snapshot)).toBe('empty')
    })

    test('the forked Claude still drawing its banner: no input line, the pane says starting', async () => {
        const { service } = await child(BANNER, 'claude')
        const snapshot = await service.getConversation('c1')
        expect(snapshot.unavailable).toBe('not-found')
        expect(snapshot.inputShown).toBeFalsy()
        expect(threadPaneWaiting(snapshot)).toBe('starting')
    })

    test('a child that is a plain shell (no agent): starting, as before', async () => {
        const { service } = await child(['$ '], undefined)
        const snapshot = await service.getConversation('c1')
        expect(snapshot.unavailable).toBe('no-conversation')
        expect(snapshot.inputShown).toBeFalsy()
        expect(threadPaneWaiting(snapshot)).toBe('starting')
    })

    test('the box appearing is a change the open pane hears without a reload', async () => {
        const { service, show, changes } = await child(BANNER, 'claude')
        service.subscribe('c1')
        expect((await service.getConversation('c1')).inputShown).toBeFalsy()
        const before = changes.length
        await show([...BANNER, ...BOX])
        await expect.poll(() => changes.length, { timeout: 5_000 }).toBeGreaterThan(before)
        expect((await service.getConversation('c1')).inputShown).toBe(true)
        service.unsubscribe('c1')
    })

    test('the pane rule: turns show, a read failure shows its notice, a working or asking child is up', () => {
        const base = { turns: [], working: false, prompt: null }
        expect(threadPaneWaiting({ ...base })).toBe('empty')
        expect(threadPaneWaiting({ ...base, turns: [{ role: 'user', ts: 't', parts: [] }] as never })).toBeNull()
        expect(threadPaneWaiting({ ...base, unavailable: 'read-failed', inputShown: true })).toBeNull()
        expect(threadPaneWaiting({ ...base, unavailable: 'not-found' })).toBe('starting')
        expect(threadPaneWaiting({ ...base, unavailable: 'not-found', working: true })).toBe('empty')
        expect(threadPaneWaiting({ ...base, unavailable: 'no-conversation', prompt: { signature: 's' } as never })).toBe('empty')
    })
})
