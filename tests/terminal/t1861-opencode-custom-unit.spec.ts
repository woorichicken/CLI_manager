import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ConversationService } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { screens } from './fixtures/opencode/2.5.1/questions.json'

// Reapply the panel backgrounds measured in OpenCode 2.5.1 to its captured question rows.
async function question(cols: number, right = cols - 2) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', 's', cols, 36)
    const paint = (rows: string[], edge: number) => {
        const body = rows.map(row => '\x1b[48;5;232m  \x1b[48;5;233m' + row.slice(2).replace('┃  3.', '┃  \x1b[38;5;12m3.\x1b[39m') + '\x1b[K\x1b[' + (edge + 1) + 'G\x1b[48;5;232m  \x1b[0m')
        events.emit('output', 's', '\x1b[?1049h\x1b[H' + body.join('\r\n'))
    }
    paint(screens.custom, right)
    await mirror.flush('s')
    const writes: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/project', cliToolName: 'opencode' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true,
        writeInput: (_, data) => {
            writes.push(data)
            if (data === '3') paint(screens.editing, right)
            else if (data !== '\r') paint(screens.typed.map(line => line.replace('Triangle', data)), right)
        },
        type: async () => true, onChange: () => {}
    })
    const { signature } = (await service.getConversation('s')).prompt!
    const answer = (customText: string) => service.answerPrompt('s', { signature, customText })
    return { writes, answer, close() { service.forget('s'); mirror.detach('s') } }
}

test('T1861 wrapped or unreadable custom answers send no keys, even the option number', async () => {
    const q = await question(80)
    try {
        for (const text of ['x'.repeat(68), '한'.repeat(34), 'Green… maybe', 'two\nlines', 'one\rtwo', 'one\u2028two']) {
            expect(await q.answer(text)).toMatchObject({ status: 'rejected', reason: 'bad_answer', message: 'Answer this question in the terminal.' })
            expect(q.writes).toEqual([])
        }
        const exact = '한'.repeat(33) + 'x'
        expect(await q.answer(exact)).toEqual({ status: 'answered' })
        expect(q.writes).toEqual(['3', exact, '\r'])
    } finally { q.close() }
})

test('T1861 the OpenCode sidebar reduces the answer width in a wide terminal', async () => {
    const q = await question(160, 116)
    try {
        expect(await q.answer('x'.repeat(106))).toMatchObject({ status: 'rejected', reason: 'bad_answer' })
        expect(q.writes).toEqual([])
        const exact = 'x'.repeat(105)
        expect(await q.answer(exact)).toEqual({ status: 'answered' })
        expect(q.writes).toEqual(['3', exact, '\r'])
    } finally { q.close() }
})
