import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { screenShowsBusy } from '../../src/main/screenLines'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T451 — fb-1212 9ac97de0: agy's Chat showed no «working» (no Stop) while a turn ran. With a message waiting in
 * agy's queue, its footer reads `Press up to edit queued messages` instead of `esc to cancel` (agy 1.5.29,
 * recorded 2026-12-12: `sleep 45` running, a second message sent mid-turn — fixtures/agy/agy-1.5.29-*, account
 * and paths masked).
 */

const agy = (name: string): string[] => readFileSync(join(__dirname, 'fixtures', 'agy', name), 'utf8').replace(/\n$/, '').split('\n')

async function mirrorShowing(rows: string[]): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const terminals = { events, getSize: () => ({ cols: 112, rows: 41 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', 's1', 112, 41)
    events.emit('output', 's1', rows.join('\r\n'))
    await mirror.flush('s1')
    return mirror
}

test.describe('T451 agy with a queued message is still working', () => {
    test('the recorded 1.5.29 screens: running, queued, queued with a task row', async () => {
        expect(screenShowsBusy(agy('agy-1.5.29-working.txt'))).toBe(true)
        expect(screenShowsBusy(agy('agy-1.5.29-queued.txt'))).toBe(true)
        expect(screenShowsBusy(agy('agy-1.5.29-queued-task.txt'))).toBe(true)
        const mirror = await mirrorShowing(agy('agy-1.5.29-queued.txt'))
        expect(mirror.screenStatus('s1')).toEqual({ busy: true, question: null })
        expect(mirror.showsAwaitingInput('s1')).toBe(false)
    })

    test('the report screen (Gemini 4 Neon, a cross-session message queued)', () => {
        const rows = [
            '● Ran 4 commands (+2 · clim sessions --all ... · find /w...) (ctrl+o to expand)',
            '⣾  Running command...',
            '▸ [session 97a9b48d → work 1d44eb1c] · reply... (alt+m to send immediately)',
            '─'.repeat(112),
            '>',
            '─'.repeat(112),
            '  Press up to edit queued messages                                                   auto · Gemini 4 Neon · high'
        ]
        expect(screenShowsBusy(rows)).toBe(true)
    })

    test('the footer alone is no turn: no spinner, or the words elsewhere', () => {
        const box = ['─'.repeat(40), '>', '─'.repeat(40)]
        expect(screenShowsBusy([...box, '  Press up to edit queued messages     auto · Gemini 4 Neon · high'])).toBe(false)
        expect(screenShowsBusy(['⣾  Running command...', ...box, '  Press up to edit queued messages', '  ? for shortcuts'])).toBe(false)
        expect(screenShowsBusy(['npm ⣾ fetching', 'Press up to edit queued messages is a hint we print'])).toBe(false)
        expect(screenShowsBusy(agy('agy-1.5.16-idle.txt'))).toBe(false)
    })
})

test.describe('T451 the Chat of a queued agy turn', () => {
    test('reads working and Stop sends Esc', async () => {
        const screen = agy('agy-1.5.29-queued.txt')
        const writes: string[] = []
        const deps: ConversationServiceDeps = {
            session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'agy' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: {
                screen: () => screen,
                flush: async () => undefined,
                lastOutputAt: () => Date.now(),
                hasExited: () => false,
                showsAwaitingInput: () => false,
                inputBox: () => ({ typed: '' }),
                codexInput: () => ({ typed: '' })
            },
            hasTerminal: () => true,
            writeInput: (_id, data) => void writes.push(data),
            type: async () => true,
            onChange: () => undefined
        }
        const conversations = new ConversationService(deps)
        expect((await conversations.getConversation('s')).working).toBe(true)
        expect(await conversations.interrupt('s')).toEqual({ status: 'stopped' })
        expect(writes).toEqual(['\x1b'])
    })
})
