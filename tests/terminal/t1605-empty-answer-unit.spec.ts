import { test, expect } from '@playwright/test'
import { createCodexTranscriptParser, parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { createAgyTranscriptParser } from '../../src/main/transcript/agyTranscript'
import { opencodeTurns } from '../../src/main/transcript/opencodeTranscript'

const at = (second: number) => new Date(Date.UTC(2026, 11, 26, 9, 0, second)).toISOString()
const row = (second: number, type: string, payload: object) => JSON.stringify({ timestamp: at(second), type, payload })
const event = (second: number, type: string, fields: object = {}) => row(second, 'event_msg', { type, turn_id: 'one', ...fields })
const prompt = [event(0, 'task_started'), event(1, 'user_message', { message: 'Status?' })]
const final = (text: string) => row(2, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text }] })
const complete = event(3, 'task_complete', { last_agent_message: null, duration_ms: 2345 })
const parse = (...lines: string[]) => parseCodexTranscript([...prompt, ...lines].join('\n'))

test('T1605 Codex keeps the prompt and its end time without inventing an answer', () => {
    expect(parse(final(''), complete)).toEqual([{
        role: 'user', ts: at(1), parts: [{ kind: 'text', text: 'Status?' }],
        done: { at: at(3), ms: 2345, noReply: true }
    }])
    expect(parse(event(2, 'agent_message', { phase: 'final_answer', message: '  ' }), complete)[0].done?.noReply).toBe(true)
})

test('T1605 a partial copy, another task, a stop or a failure cannot confirm a silent finish', () => {
    for (const end of ['', event(3, 'task_complete', { turn_id: 'other' }), event(3, 'turn_aborted'), event(3, 'task_complete', { error: { message: 'Offline' } }), event(3, 'error', { message: 'Offline' }) + '\n' + complete, event(3, 'task_started', { turn_id: 'two' }) + '\n' + event(4, 'task_complete', { turn_id: 'two' })]) {
        expect(parse(final(''), end).some(turn => turn.done)).toBe(false)
    }
    expect(parse(complete)[0].done).toBeUndefined()
    expect(parse(row(2, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer' }), complete)[0].done).toBeUndefined()
    expect(parse(final(''), event(3, 'task_complete', { last_agent_message: 'Late text' }))[0].done).toBeUndefined()
    expect(parseCodexTranscript([prompt[1], final(''), complete].join('\n'))[0].done).toBeUndefined()
    expect(parse(final(''), event(3, 'turn_aborted')).at(-1)?.parts[0]).toMatchObject({ text: '[Request interrupted by user]' })
    expect(parse(final(''), event(3, 'task_complete', { error: { message: 'Offline' } })).at(-1)?.parts[0]).toMatchObject({ source: 'error' })
})

test('T1605 a preview cannot commit a finish and late words replace it', () => {
    const parser = createCodexTranscriptParser()
    parser.write([...prompt, final('')].join('\n'))
    expect(parser.snapshot(complete.slice(0, -1))[0].done).toBeUndefined()
    expect(parser.snapshot(complete)[0].done?.noReply).toBe(true)
    expect(parser.snapshot()[0].done).toBeUndefined()
    parser.write(complete)
    const prior = parser.snapshot()
    parser.write(final('Actual reply'))
    expect(parser.snapshot()[0].done).toBeUndefined()
    expect(prior[0].done?.noReply).toBe(true)
    expect(parse(final('Real answer'), complete).at(-1)?.done).toEqual({ at: at(3), ms: 2345 })
})

test('T1605 no reply after work preserves the steps and never turns them into an answer', () => {
    const work = row(2, 'response_item', { type: 'function_call', name: 'read', arguments: '{}' })
    const turns = parse(work, final(''), complete)
    expect(turns.at(-1)?.parts).toMatchObject([{ kind: 'tool', name: 'read' }])
    expect(turns.at(-1)?.done?.noReply).toBe(true)
})

test('T1605 Claude requires a successful end_turn and preserves the duration', () => {
    const claude = (stop_reason: string, error = false) => parseClaudeTranscript([
        { type: 'user', timestamp: at(0), message: { role: 'user', content: 'Status?' } },
        { type: 'assistant', timestamp: at(2), isApiErrorMessage: error, message: { role: 'assistant', stop_reason, content: [{ type: 'text', text: '' }] } },
        { type: 'system', subtype: 'turn_duration', timestamp: at(3), durationMs: 2345 }
    ].map(value => JSON.stringify(value)).join('\n'))
    expect(claude('end_turn', true)[0].done).toBeUndefined()
    expect(claude('tool_use')[0].done).toBeUndefined()
    expect(claude('end_turn')[0].done).toEqual({ at: at(3), ms: 2345, noReply: true })
})

test('T1605 OpenCode requires stop, completed time and no error', () => {
    const read = (finish: string, completed?: number, error?: object) => opencodeTurns([
        { id: 'q', data: { role: 'user', time: { created: Date.parse(at(0)) } }, parts: [{ type: 'text', text: 'Status?' }] },
        { id: 'a', data: { role: 'assistant', finish, time: { created: Date.parse(at(1)), completed }, error }, parts: [] }
    ])[0]
    expect(read('stop').done).toBeUndefined()
    expect(read('tool-calls', Date.parse(at(3))).done).toBeUndefined()
    expect(read('stop', Date.parse(at(3)), { name: 'MessageAbortedError' }).done).toBeUndefined()
    expect(read('stop', Date.parse(at(3))).done).toMatchObject({ at: at(3), noReply: true })
})

test('T1605 Antigravity requires a completed planner response with no calls', () => {
    const parser = createAgyTranscriptParser()
    parser.write(JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Status?', status: 'DONE', created_at: at(0) }))
    const step = (status: string) => JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: '', status, created_at: at(2), tool_calls: [] })
    expect(parser.snapshot(step('RUNNING'))[0].done).toBeUndefined()
    expect(parser.snapshot(step('DONE'))[0].done).toEqual({ at: at(2), noReply: true, started: true })
})

test('T1605 Claude can write end_turn on a thinking fragment before the text of the same answer', () => {
    const first = [
        { type: 'user', timestamp: at(0), message: { role: 'user', content: 'Status?' } },
        { type: 'assistant', timestamp: at(1), message: { id: 'same', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] } }
    ]
    const text = { type: 'assistant', timestamp: at(2), message: { id: 'same', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All clear' }] } }
    const end = { type: 'system', subtype: 'turn_duration', timestamp: at(3), durationMs: 1770 }
    const read = (...rows: object[]) => parseClaudeTranscript([...first, ...rows].map(row => JSON.stringify(row)).join('\n'))
    expect(read()[0].done).toBeUndefined()
    expect(read(text, end)).toMatchObject([{ role: 'user' }, { role: 'assistant', done: { at: at(3), ms: 1770 } }])
    expect(read(text, end).some(turn => turn.done?.noReply)).toBe(false)
    expect(read(end)[0].done?.noReply).toBe(true)
})
