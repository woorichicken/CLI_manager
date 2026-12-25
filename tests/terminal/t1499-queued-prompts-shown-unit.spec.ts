import { expect, test } from '@playwright/test'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { shownThreadTurnCount, stoppedPromptTurns } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

/**
 * T1499 — messages sent one after another while Claude works. Claude takes them all in at once and writes their records
 * side by side; the Chat read the earlier ones as prompts Stop had ended, and showed nothing of them. The shape is the
 * one of Claude Code 2.1.355 to 2.1.358 (counted on 2026-12-25 in this Mac's records: 26 of 465 queued prompts were
 * hidden, each directly before another one, and Claude went on after every one). The words are made up.
 */

let clock = 0
const at = (): string => new Date(Date.UTC(2026, 11, 25, 1, 0, clock++)).toISOString()
const base = { sessionId: '00000000-0000-4000-8000-000000001499', version: '2.1.358', isSidechain: false }
const typed = (text: string) => ({ ...base, type: 'user', timestamp: at(), message: { role: 'user', content: text } })
const says = (text: string) => ({ ...base, type: 'assistant', timestamp: at(), message: { role: 'assistant', id: `m${clock}`, content: [{ type: 'text', text }] } })
const queued = (prompt: string) => ({ ...base, type: 'attachment', timestamp: at(), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt } })
const MARKER = '[Request interrupted by user]'

const read = (...records: object[]): ConversationTurn[] => parseClaudeTranscript(records.map((record) => JSON.stringify(record)).join('\n') + '\n')
const wordsOf = (turn: ConversationTurn): string => turn.parts.map((part) => ('text' in part ? part.text : '')).join('')
const hiddenWords = (turns: ConversationTurn[]): string[] => [...stoppedPromptTurns(turns)].map((index) => wordsOf(turns[index]))

test('messages Claude took in together while it worked are all shown', () => {
    const turns = read(typed('Paint the fence'), says('Starting.'), queued('Use blue'), queued('And the gate too'), queued('Then stop'), says('Done, all blue.'))
    expect(turns.map(wordsOf)).toEqual(['Paint the fence', 'Starting.', 'Use blue', 'And the gate too', 'Then stop', 'Done, all blue.'])
    expect(hiddenWords(turns)).toEqual([])
    expect(shownThreadTurnCount(turns, true)).toBe(6)
})

test('one taken in is shown when the next message is another session\'s, or typed after the turn', () => {
    const both = read(typed('Paint the fence'), says('Starting.'), queued('Use blue'), queued('Report: the gate is done'), says('Noted.'))
    expect(hiddenWords(both.map((turn) => (wordsOf(turn).startsWith('Report') ? { ...turn, via: { kind: 'api', from: 'gate' } } : turn)))).toEqual([])
    expect(hiddenWords(read(typed('Paint the fence'), says('Starting.'), queued('Use blue'), typed('Anything left?'), says('No.')))).toEqual([])
})

test('a prompt still without an answer when the next one was taken in was not stopped: its turn was running', () => {
    expect(hiddenWords(read(typed('Paint the fence'), queued('Use blue'), says('Done, in blue.')))).toEqual([])
})

test('what Stop ended before an answer stays hidden, with its marker', () => {
    expect(hiddenWords(read(typed('Paint the fence'), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence'])
    expect(hiddenWords(read(typed('Paint the fence'), typed(MARKER), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence', MARKER])
    expect(hiddenWords(read(typed('Paint the fence'), typed(MARKER), queued('Use blue'), says('Done.')))).toEqual(['Paint the fence', MARKER])
})

test('the count under a thread is what its panel shows when Stop came after one was taken in', () => {
    const turns = read(typed('Paint the fence'), says('Starting.'), queued('Use blue'), typed(MARKER))
    expect(hiddenWords(turns)).toEqual([])
    expect(shownThreadTurnCount(turns, true)).toBe(turns.length)
})
