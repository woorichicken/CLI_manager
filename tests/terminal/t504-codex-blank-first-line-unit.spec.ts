import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T504 — found-defects «Codex multi-line draft» (fb-1217-chat W1): a Codex draft started with an empty line
 * (Ctrl+J, then the words) shows a bare `›` row over its indented words. The input line was read from the `›` row
 * alone — empty — so a Chat send and an Autocron attach typed into the person's draft. Codex 0.178 recorded
 * 2026-12-17 (an isolated CODEX_HOME): rule · `›` · `  second line of the draft` · rule · the model row (dim). After Ctrl+J
 * twice the box keeps the empty lines: rule · `›` · (blank) · `  third line after two empty` · (blank) · `  last words` · rule.
 */

const COLS = 110
const RULE = '─'.repeat(COLS - 3)
const DIM = (text: string): string => `\x1b[2m${text}\x1b[22m`

async function codexMirror(rows: string[], cursor?: { row: number; col: number }): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 36 }), hasTerminal: () => true } as never)
    events.emit('created', 's1', COLS, 36)
    events.emit('output', 's1', rows.join('\r\n') + (cursor ? `\x1b[${cursor.row + 1};${cursor.col + 1}H` : ''))
    await mirror.flush('s1')
    return mirror
}

function codexChat(mirror: TerminalMirror): { service: ConversationService; sent: string[] } {
    const sent: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'codex' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, text) => (sent.push(text), true),
        onChange: () => undefined
    })
    return { service, sent }
}

const footer = [DIM('  GPT-6.3-Astra low · /tmp/fixture/work'), DIM('  ← for agents · ? for shortcuts')]

test.describe('T504 a Codex draft that starts with an empty line is text in the line', () => {
    test('0.178: a bare `›` over the draft\'s words reads as the words; a Chat send is refused, nothing typed', async () => {
        const mirror = await codexMirror(['• Done.', '', RULE, '›', '  second line of the draft', RULE, ...footer])
        expect(mirror.codexInput('s1')).toEqual({ typed: 'second line of the draft', typedRows: 1, suggestion: '' })
        const { service, sent } = codexChat(mirror)
        expect(await service.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        expect(sent).toEqual([])
    })

    test('0.166 (no box): the same under a bare `›`, up to the blank row', async () => {
        const mirror = await codexMirror(['• Done.', '', '›', '  second line of the draft', '', DIM('  GPT-6.1-Sol xhigh · Context 97% left')])
        expect(mirror.codexInput('s1')?.typed).toBe('second line of the draft')
    })

    test('0.178 keeps empty lines inside its box: every row down to the bottom rule is read', async () => {
        const rows = ['• Done.', '', RULE, '›', '', '  third line after two empty', '', '  last words', RULE, ...footer]
        const mirror = await codexMirror(rows, { row: 7, col: 12 })
        expect(mirror.codexInput('s1')).toEqual({ typed: 'third line after two empty last words', typedRows: 2, suggestion: '' })
        const { service, sent } = codexChat(mirror)
        expect(await service.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        expect(sent).toEqual([])
        const cursorAtTop = await codexMirror(rows, { row: 3, col: 2 })
        expect(cursorAtTop.codexInput('s1')?.typed).toBe('third line after two empty last words')
    })

    test('no box (0.166): past empty lines down to the cursor, not the model row under the draft', async () => {
        const rows = ['• Done.', '', '›', '', '  words after an empty line', '', DIM('  GPT-6.1-Sol xhigh · Context 97% left')]
        expect((await codexMirror(rows, { row: 4, col: 28 })).codexInput('s1')?.typed).toBe('words after an empty line')
        const plain = ['• Done.', '', '›', '', '  words after an empty line', '', '  GPT-6.1-Sol xhigh · Context 97% left']
        // 0.178's footer is not dim (recorded): under a bare `›` it is read along — the line is not empty either way
        expect((await codexMirror(plain, { row: 4, col: 28 })).codexInput('s1')?.typed).toMatch(/^words after an empty line/)
    })

    test('the draft\'s own words are never taken for the box edge or the hint: a rule, «? for shortcuts», wide letters', async () => {
        const rows = ['• Done.', '', RULE, '›', '', '', '  ────────', '  ? for shortcuts', '', '  한글 전각 ＡＢＣ 초안', RULE, ...footer]
        const mirror = await codexMirror(rows, { row: 9, col: 20 })
        expect(mirror.codexInput('s1')).toEqual({ typed: '──────── ? for shortcuts 한글 전각 ＡＢＣ 초안', typedRows: 3, suggestion: '' })
        const onlyHint = await codexMirror(['• Done.', '', RULE, '›', '', '  ? for shortcuts', RULE, ...footer], { row: 5, col: 17 })
        expect(onlyHint.codexInput('s1')?.typed).toBe('? for shortcuts')
        const onlyRule = await codexMirror(['• Done.', '', RULE, '›', '', '  ────────', RULE, ...footer], { row: 5, col: 10 })
        expect(onlyRule.codexInput('s1')?.typed).toBe('────────')
        const { service, sent } = codexChat(onlyRule)
        expect(await service.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        expect(sent).toEqual([])
    })

    test('no box: rows down to the cursor are the draft, whatever they say; the hint under it is not', async () => {
        const typed = await codexMirror(['• Done.', '', '›', '', '  ? for shortcuts', '', DIM('  GPT-6.1-Sol xhigh · Context 97% left')], { row: 4, col: 17 })
        expect(typed.codexInput('s1')?.typed).toBe('? for shortcuts')
        const rightUnder = await codexMirror(['• Done.', '', '›', '  ? for shortcuts', DIM('  GPT-6.1-Sol xhigh · Context 97% left')], { row: 3, col: 17 })
        expect(rightUnder.codexInput('s1')?.typed).toBe('? for shortcuts')
        const wide = await codexMirror(['• Done.', '', '›', '  ────────', '', '  한글 전각 ＡＢＣ', DIM('  ? for shortcuts')], { row: 5, col: 18 })
        expect(wide.codexInput('s1')).toEqual({ typed: '──────── 한글 전각 ＡＢＣ', typedRows: 2, suggestion: '' })
        const hint = await codexMirror(['• Done.', '', `› ${DIM('Ask Codex to do anything')}`, '  ? for shortcuts'], { row: 2, col: 2 })
        expect(hint.codexInput('s1')?.typed).toBe('')
    })

    test('no box, the cursor moved up to a bare `›` (↑): the draft under it is still read — only the dim placeholder means empty', async () => {
        const up = await codexMirror(['• Done.', '', '›', '', '  실제 글 under an empty first line', '  GPT-6.3-Astra low · Context 100% left · 0 in · 0 out'], { row: 2, col: 1 })
        expect(up.codexInput('s1')?.typed).toMatch(/^실제 글 under an empty first line/)
        const { service, sent } = codexChat(up)
        expect(await service.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'input_busy' })
        expect(sent).toEqual([])
        const empty = await codexMirror(['• Done.', '', `› ${DIM('Ask Codex to do anything')}`, '  GPT-6.3-Astra low · Context 100% left · 0 in · 0 out'], { row: 2, col: 2 })
        expect(empty.codexInput('s1')).toEqual({ typed: '', typedRows: 0, suggestion: '' })
    })

    test('an empty composer stays empty: its placeholder, the hint under it (the cursor in the composer, as chat-mock keeps it), the model row after the rule', async () => {
        const boxed = await codexMirror(['• Done.', '', RULE, `› ${DIM('Ask Codex to do anything')}`, RULE, ...footer])
        expect(boxed.codexInput('s1')).toEqual({ typed: '', typedRows: 0, suggestion: '' })
        const { service, sent } = codexChat(boxed)
        expect(await service.send('s1', 'hello')).toEqual({ status: 'sent' })
        expect(sent).toEqual(['hello'])
        const mock = await codexMirror(['• Done.', '', `› ${DIM('Ask Codex to do anything')}`, '  ? for shortcuts'], { row: 2, col: 2 })
        expect(mock.codexInput('s1')).toEqual({ typed: '', typedRows: 0, suggestion: '' })
    })
})
