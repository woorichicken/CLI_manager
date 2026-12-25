import { expect, test } from '@playwright/test'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { stoppedPromptTurns } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

/**
 * T1515 — messages that waited in Claude's queue until a turn was over. Claude sends them one right after the other, each
 * as a prompt of its own, and the Chat took the earlier one for a prompt Stop had ended. The record says which came out of
 * the queue (`queue-operation`, `dequeue`). Shapes counted on 2026-12-25 in one Mac's records: 8 such pairs, 1 with both
 * sent at once and 7 with the second sent right behind the first. The words are made up.
 */

let clock = 0
const at = (): string => new Date(Date.UTC(2026, 11, 25, 2, 0, clock++)).toISOString()
const base = { sessionId: '00000000-0000-4000-8000-000000001515', version: '2.1.358', isSidechain: false }
const typed = (text: string) => ({ ...base, type: 'user', timestamp: at(), message: { role: 'user', content: text } })
const says = (text: string) => ({ ...base, type: 'assistant', timestamp: at(), message: { role: 'assistant', id: `m${clock}`, content: [{ type: 'text', text }] } })
const over = () => ({ ...base, type: 'system', subtype: 'turn_duration', durationMs: 10, timestamp: at() })
const queue = (operation: string, content?: string) => ({ type: 'queue-operation', operation, timestamp: at(), sessionId: base.sessionId, ...(content ? { content } : {}) })
const MARKER = '[Request interrupted by user]'
const TASK = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>'

const read = (...records: object[]): ConversationTurn[] => parseClaudeTranscript(records.map((record) => JSON.stringify(record)).join('\n') + '\n')
const wordsOf = (turn: ConversationTurn): string => turn.parts.map((part) => ('text' in part ? part.text : '')).join('')
const hiddenWords = (turns: ConversationTurn[]): string[] => [...stoppedPromptTurns(turns)].map((index) => wordsOf(turns[index]))

test('two sent together once the turn was over are both shown', () => {
    // Claude takes them out before it writes the last answer of the turn that is ending
    const turns = read(typed('Paint the fence'), queue('enqueue', 'Now the gate'), queue('enqueue', 'And the door'), queue('dequeue'), queue('dequeue'), says('Done.'), over(), typed('Now the gate'), typed('And the door'), says('Both done.'))
    expect(turns.map(wordsOf)).toEqual(['Paint the fence', 'Done.', 'Now the gate', 'And the door', 'Both done.'])
    expect(hiddenWords(turns)).toEqual([])
})

test('a prompt is shown when the next one came out of the queue right behind it', () => {
    expect(hiddenWords(read(typed('Paint the fence'), says('Done.'), over(), typed('Now the gate'), queue('enqueue', 'And the door'), queue('dequeue'), typed('And the door'), says('Both done.')))).toEqual([])
})

test('what Stop ended before an answer stays hidden', () => {
    expect(hiddenWords(read(typed('Paint the fence'), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence'])
    expect(hiddenWords(read(queue('enqueue', 'Paint the fence'), queue('dequeue'), typed('Paint the fence'), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence'])
    expect(hiddenWords(read(typed('Paint the fence'), typed(MARKER), queue('enqueue', 'Paint the gate'), queue('dequeue'), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence', MARKER])
})

test('what left the queue otherwise, before a prompt that was answered, or as a task\'s notice says nothing of the next prompt', () => {
    const next = [typed('Paint the fence'), typed('Paint the gate'), says('Done.')]
    expect(hiddenWords(read(typed('Paint the fence'), queue('enqueue', 'x'), queue('remove'), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence'])
    expect(hiddenWords(read(queue('enqueue', 'x'), queue('dequeue'), queue('dequeue'), queue('dequeue'), typed('x'), says('Done.'), ...next))).toEqual(['Paint the fence'])
    expect(hiddenWords(read(typed('Paint the fence'), queue('enqueue', TASK), queue('dequeue'), typed(TASK), typed('Paint the gate'), says('Done.')))).toEqual(['Paint the fence'])
})
