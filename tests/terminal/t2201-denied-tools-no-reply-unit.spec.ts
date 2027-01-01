import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { finishedAnswer } from '../../src/main/FinishedSessions'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'

/** T2201 — a Claude turn whose tools were all refused by a hook, and that ended with no words, is a finish without a reply. */

// Records of Claude Code 2.1.358 with a hook that refuses every tool; the words and the hook's path are changed.
const real = readFileSync(path.join(__dirname, 'fixtures/claude-358/tool-hook-no-reply.jsonl'), 'utf8').trim().split('\n')
type Row = { type: string; subtype?: string; uuid: string; timestamp: string; message?: { content: { type: string; content?: string; is_error?: boolean; text?: string }[]; stop_reason?: string } }
const rows = (): Row[] => real.map((line) => JSON.parse(line))
const parse = (records: Row[]) => parseClaudeTranscript(records.map((row) => JSON.stringify(row)).join('\n'))
const results = (records: Row[]) => records.flatMap((row) => (row.type === 'user' && Array.isArray(row.message?.content) ? row.message.content.filter((block) => block.type === 'tool_result') : []))
const silent = (records: Row[]): boolean => parse(records).some((turn) => turn.done?.noReply)
const row = (after: Row, rest: object): Row => ({ ...after, uuid: `${after.uuid}-next`, parentUuid: after.uuid, ...rest }) as Row

test('T2201 the turn is marked, keeps its two tools, and is told once as finished with no reply', () => {
    const turns = parse(rows())
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant'])
    expect(turns[1].done).toMatchObject({ ms: 276, noReply: true })
    expect(turns[1].parts.map((part) => part.kind)).toEqual(['tool', 'tool'])
    expect(finishedAnswer(turns, 0)).toEqual({ text: 'Finished with no reply.', byApp: true })
})

test('T2201 a refusal in the hook\'s JSON, which names no command, counts too', () => {
    const records = rows()
    for (const result of results(records)) result.content = 'PreToolUse:Bash hook error: The fixture policy blocked this command.'
    expect(silent(records)).toBe(true)
})

test('T2201 what the agent says later is a turn of its own', () => {
    const records = rows()
    records.push(row(records.at(-1)!, { type: 'assistant', subtype: undefined, message: { id: 'msg_later', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Later words' }] } }))
    const turns = parse(records)
    expect(turns.map((turn) => turn.done?.noReply ?? false)).toEqual([false, true, false])
    expect(finishedAnswer(turns, 0)?.text).toBe('Later words')
})

const asBefore: [string, (records: Row[]) => Row[]][] = [
    ['still running: no end of the turn', (records) => records.slice(0, -1)],
    ['a tool without its result', (records) => records.filter((one) => results([one])[0] !== results(records)[1])],
    ['the person refused the permission', (records) => { results(records)[1].content = "The user doesn't want to proceed with this tool use. The tool use was rejected."; return records }],
    ['every permission refused by the person', (records) => { for (const result of results(records)) result.content = "The user doesn't want to proceed with this tool use. The tool use was rejected."; return records }],
    ['one tool that worked', (records) => { Object.assign(results(records)[1], { is_error: false, content: 'done' }); return records }],
    ['a tool that failed by itself', (records) => { results(records)[1].content = 'Exit code 1'; return records }],
    ['a tool that printed such a line', (records) => { results(records)[1].is_error = false; return records }],
    ['a tool its host runs (Senpi)', (records) => { results(records)[1].content = 'PreToolUse:Bash hook error: Senpi runs this tool on the host and returns its result as the next user message'; return records }],
    ['stopped by the person', (records) => [...records.slice(0, -1), row(records.at(-2)!, { type: 'user', subtype: undefined, message: { role: 'user', content: '[Request interrupted by user]' } }), records.at(-1)!]],
    ['words after the refusals', (records) => [...records.slice(0, -2), row(records.at(-3)!, { type: 'assistant', isMeta: undefined, message: { id: 'msg_words', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'I could not run it.' }] } }), ...records.slice(-2)]]
]
for (const [name, change] of asBefore) {
    test(`T2201 not a finish without a reply: ${name}`, () => {
        expect(silent(change(rows()))).toBe(false)
    })
}
