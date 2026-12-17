import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T502 — fb-1217-chat W1 (a code-read candidate of the request session): «Clear and send» emptied Claude's box
 * with Ctrl+K · Ctrl+U outside the session's typing lane and before asking which program is in front. A message
 * being typed into the terminal at that moment (a queued one, Send now) lost its text to the keys, and with only
 * the shell left the keys went to the shell's line.
 */

const COLS = 100
const ROWS = 24
const RULE = '─'.repeat(COLS)
const screenWith = (row: string): string[] => ['⏺ done', '', RULE, row, RULE, '  ? for shortcuts']

async function session(front: () => Promise<string | null>) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    events.emit('created', 's1', COLS, ROWS)
    const show = async (row: string): Promise<void> => {
        events.emit('output', 's1', `\x1b[2J\x1b[H${screenWith(row).join('\r\n')}`)
        await mirror.flush('s1')
    }
    await show('❯ ')
    const log: string[] = []
    let release: () => void = () => undefined
    let holdTyping = false
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: (_id, data) => {
            log.push(`key:${JSON.stringify(data)}`)
            if (data === '\x15') void show('❯ ')
        },
        type: async (_id, text) => {
            log.push(`type:${text}`)
            if (holdTyping) {
                holdTyping = false
                await new Promise<void>((resolve) => (release = resolve))
            }
            log.push(`typed:${text}`)
            return true
        },
        onChange: () => undefined,
        agentProcess: front
    })
    return { service, show, log, hold: () => (holdTyping = true), release: () => release() }
}

test.describe('T502 Clear and send waits for the typing lane and the agent', () => {
    test('only the shell in front: nothing is cleared, the send is refused as no agent', async () => {
        const { service, show, log } = await session(async () => null)
        await show('❯ half typed')
        const result = await service.send('s1', 'hello', undefined, { clearDraft: 'half typed' })
        expect(result).toMatchObject({ status: 'rejected' })
        expect(log).toEqual([])
    })

    test('a message being typed: the keys wait until it is done', async () => {
        const { service, show, log, hold, release } = await session(async () => '4242')
        hold()
        const first = service.send('s1', 'first message')
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(log).toEqual(['type:first message'])
        await show('❯ half typed')
        const second = service.send('s1', 'hello', undefined, { clearDraft: 'half typed' })
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(log.filter((entry) => entry.startsWith('key:'))).toEqual([])
        release()
        expect(await first).toEqual({ status: 'sent' })
        await second
        const typedAt = log.indexOf('typed:first message')
        const firstKey = log.findIndex((entry) => entry.startsWith('key:'))
        expect(typedAt).toBeGreaterThanOrEqual(0)
        expect(firstKey === -1 || firstKey > typedAt).toBe(true)
    })

    test('revoke-during-lane-wait: a phone that loses access while its Clear and send waits sends no key', async () => {
        const { service, show, log, hold, release } = await session(async () => '4242')
        hold()
        const first = service.send('s1', 'first message')
        await new Promise((resolve) => setTimeout(resolve, 20))
        await show('❯ half typed')
        let allowed = true
        const phone = { origin: 'device:phone-1', allowed: () => allowed }
        const second = service.send('s1', 'hello', phone, { clearDraft: 'half typed' })
        await new Promise((resolve) => setTimeout(resolve, 50))
        allowed = false
        release()
        await first
        expect(await second).toMatchObject({ status: 'rejected' })
        expect(log.filter((entry) => entry.startsWith('key:'))).toEqual([])
        expect(log.filter((entry) => entry.startsWith('type:'))).toEqual(['type:first message'])
    })

    test('revoke-during-lane-wait on Stop\'s returned prompt: no key after the phone lost access', async () => {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
        events.emit('created', 's1', COLS, ROWS)
        let rows = ['❯ line one of the prompt', '  line two of the prompt']
        const draw = async (): Promise<void> => {
            events.emit('output', 's1', `\x1b[2J\x1b[H${['⏺ done', '', RULE, ...rows, RULE, '  ? for shortcuts'].join('\r\n')}`)
            await mirror.flush('s1')
        }
        await draw()
        let allowed = true
        const keys: string[] = []
        const service = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: (_id, data) => {
                keys.push(data)
                if (data === '\x15') {
                    rows = rows.slice(0, -1)
                    if (rows[0] && !rows[0].startsWith('❯')) rows[0] = `❯ ${rows[0].trim()}`
                    allowed = false
                    void draw()
                }
            },
            type: async () => true,
            onChange: () => undefined
        })
        const phone = { origin: 'device:phone-1', allowed: () => allowed }
        const result = await service.takeTerminalDraft('s1', phone, 'line one of the prompt line two of the prompt')
        expect(result).toEqual({ status: 'left', reason: 'kept' })
        expect(keys).toEqual(['\x0b', '\x15'])
    })
})
