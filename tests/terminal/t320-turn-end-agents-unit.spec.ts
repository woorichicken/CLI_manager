import { test, expect } from '@playwright/test'
import { createCodexTranscriptParser, parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { createAgyTranscriptParser } from '../../src/main/transcript/agyTranscript'
import { opencodeTurns, type OpencodeMessage } from '../../src/main/transcript/opencodeTranscript'
import { readSession } from '../../src/main/transcript/opencodeStore'
import { storeV1 } from './ovis-port/opencodeStoreV1'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * T320 — the turn-end line for agents other than Claude (fb-1205 ddb24d92: a side panel's Antigravity turn said only
 * «Antigravity», while a Claude turn said «Took 16s · done 8:31»). The parsers put `done` on a finished answer when
 * their record says it finished; the chat draws «Took … · done …» from it (Antigravity: «done …» only).
 *
 * Record shapes are synthetic, keyed as the agents write them (measured 2026-12-05 on this Mac's records, words not
 * copied): Codex 0.17x `task_complete` carries `duration_ms`, `started_at`, `completed_at`; agy 1.5.16 steps carry
 * only `created_at`, the time a step started (a planner's tool results come seconds after its `created_at`);
 * OpenCode assistant messages carry `time.created`/`time.completed` and `finish`.
 */

const codexLine = (ts: string, type: string, payload: Record<string, unknown>): string =>
    JSON.stringify({ timestamp: ts, type, payload })
const codexTurn = (complete: Record<string, unknown>): string[] => [
    codexLine('2026-12-05T01:00:00.000Z', 'event_msg', { type: 'task_started', turn_id: 't1' }),
    codexLine('2026-12-05T01:00:00.000Z', 'event_msg', { type: 'user_message', message: 'List the files', kind: 'plain' }),
    codexLine('2026-12-05T01:00:10.000Z', 'event_msg', { type: 'agent_message', message: 'Two files.', phase: 'final_answer' }),
    codexLine('2026-12-05T01:00:12.000Z', 'event_msg', { type: 'task_complete', turn_id: 't1', ...complete })
]

test.describe('T320 Codex: task_complete ends the answer', () => {
    test('duration_ms is how long it took; the record time is when it ended', () => {
        const turns = parseCodexTranscript(codexTurn({ last_agent_message: 'Two files.', duration_ms: 11_500 }).join('\n'))
        const answer = turns.find((turn) => turn.role === 'assistant')!
        expect(answer.done).toEqual({ at: '2026-12-05T01:00:12.000Z', ms: 11_500 })
    })

    test('an older record without duration_ms: measured from the turn start', () => {
        const turns = parseCodexTranscript(codexTurn({}).join('\n'))
        expect(turns.find((turn) => turn.role === 'assistant')!.done).toEqual({ at: '2026-12-05T01:00:12.000Z', ms: 12_000 })
    })

    test('a failed turn, a stopped turn, another turn\'s completion and one still running get no line', () => {
        const failed = parseCodexTranscript(codexTurn({ error: { message: 'usage limit' } }).join('\n'))
        expect(failed.find((turn) => turn.role === 'assistant')!.done).toBeUndefined()
        const stopped = codexTurn({}).slice(0, 3).concat(codexLine('2026-12-05T01:00:12.000Z', 'event_msg', { type: 'turn_aborted', reason: 'interrupted' }))
        expect(parseCodexTranscript(stopped.join('\n')).find((turn) => turn.role === 'assistant')!.done).toBeUndefined()
        const other = codexTurn({}).slice(0, 3).concat(codexLine('2026-12-05T01:00:12.000Z', 'event_msg', { type: 'task_complete', turn_id: 'sub-agent' }))
        expect(parseCodexTranscript(other.join('\n')).find((turn) => turn.role === 'assistant')!.done).toBeUndefined()
        expect(parseCodexTranscript(codexTurn({}).slice(0, 3).join('\n')).find((turn) => turn.role === 'assistant')!.done).toBeUndefined()
    })

    test('read as it grows: more answer after the completion takes the line back', () => {
        const parser = createCodexTranscriptParser()
        parser.write(codexTurn({ duration_ms: 1_000 }).join('\n') + '\n')
        expect(parser.snapshot().at(-1)!.done?.ms).toBe(1_000)
        parser.write(codexLine('2026-12-05T01:00:20.000Z', 'event_msg', { type: 'agent_message', message: 'One more thing.' }) + '\n')
        expect(parser.snapshot().at(-1)!.done).toBeUndefined()
    })
})

const agyLine = (index: number, type: string, fields: Record<string, unknown>): string =>
    JSON.stringify({ step_index: index, type, status: 'DONE', created_at: `2026-12-05T01:55:${String(40 + index).padStart(2, '0')}Z`, ...fields }) + '\n'
const agyUser = (index: number, text: string): string => agyLine(index, 'USER_INPUT', { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })
const agyPlanner = (index: number, content: string, calls: unknown[] = []): string => agyLine(index, 'PLANNER_RESPONSE', { content, tool_calls: calls, model: 'gemini-3.8-flash-low' })
const agyResult = (index: number, text: string): string => agyLine(index, 'GENERIC', { content: `Created At: x\nCompleted At: y\n${text}` })
const agyTurns = (text: string) => {
    const parser = createAgyTranscriptParser()
    parser.write(text)
    return parser.snapshot()
}

test.describe('T320 Antigravity: a planner response without tool calls ends the answer', () => {
    test('done is when that last answer started — agy records no length, and says so', () => {
        const turns = agyTurns(agyUser(0, 'ls') + agyPlanner(1, '', [{ name: 'run_command', args: { CommandLine: 'ls' } }]) + agyResult(2, 'a\nb') + agyPlanner(3, 'Two files.'))
        expect(turns.at(-1)!.done).toEqual({ at: '2026-12-05T01:55:43Z', started: true })
    })

    test('still calling tools, or waiting for a result: no line', () => {
        expect(agyTurns(agyUser(0, 'ls') + agyPlanner(1, '', [{ name: 'run_command', args: { CommandLine: 'ls' } }])).at(-1)!.done).toBeUndefined()
        expect(agyTurns(agyUser(0, 'ls') + agyPlanner(1, '', [{ name: 'run_command', args: { CommandLine: 'ls' } }]) + agyResult(2, 'a')).at(-1)!.done).toBeUndefined()
    })

    test('an earlier answer keeps its line when the next prompt comes; a turn that only called tools gets none', () => {
        const turns = agyTurns(agyUser(0, 'one') + agyPlanner(1, 'first') + agyUser(2, 'two') + agyPlanner(3, '', [{ name: 'run_command', args: { CommandLine: 'ls' } }]))
        const answers = turns.filter((turn) => turn.role === 'assistant')
        expect(answers.map((turn) => turn.done)).toEqual([{ at: '2026-12-05T01:55:41Z', started: true }, undefined])
        // stopped mid-tools, then asked again: the stopped turn says nothing, as a stopped Codex or OpenCode turn
        const stopped = agyTurns(agyUser(0, 'one') + agyPlanner(1, '', [{ name: 'run_command', args: { CommandLine: 'ls' } }]) + agyResult(2, 'a') + agyUser(3, 'two') + agyPlanner(4, 'second'))
        expect(stopped.filter((turn) => turn.role === 'assistant').map((turn) => turn.done)).toEqual([undefined, { at: '2026-12-05T01:55:44Z', started: true }])
    })
})

const at = (second: number): number => Date.UTC(2026, 11, 5, 2, 0, second)
const ocUser = (id: string, second: number, text: string): OpencodeMessage => ({ id, data: { role: 'user', time: { created: at(second) } }, parts: [{ type: 'text', text }] })
const ocStep = (id: string, created: number, completed: number | undefined, finish: string, text: string): OpencodeMessage =>
    ({ id, data: { role: 'assistant', time: { created: at(created), ...(completed === undefined ? {} : { completed: at(completed) }) }, finish, modelID: 'big-pickle' }, parts: [{ type: 'text', text }] })

test.describe('T320 OpenCode: the step that finished with stop ends the answer', () => {
    test('completed − the prompt is how long it took', () => {
        const turns = opencodeTurns([ocUser('u1', 0, 'ls'), ocStep('a1', 1, 4, 'tool-calls', 'looking'), ocStep('a2', 4, 9, 'stop', 'Two files.')])
        expect(turns.at(-1)!.done).toEqual({ at: new Date(at(9)).toISOString(), ms: 9_000 })
    })

    test('a step that has not completed, or stopped for tools, gets no line', () => {
        expect(opencodeTurns([ocUser('u1', 0, 'ls'), ocStep('a1', 1, 4, 'tool-calls', 'looking')]).at(-1)!.done).toBeUndefined()
        expect(opencodeTurns([ocUser('u1', 0, 'ls'), ocStep('a1', 1, undefined, 'stop', 'Two files.')]).at(-1)!.done).toBeUndefined()
    })
})

test('T320 OpenCode 1.18.15 recorded rows: the two answered turns end, the interrupted one does not', () => {
    // the same real store rows T194 reads (fixtures/opencode/opencode-1.18.15-session.json)
    const rows = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opencode', 'opencode-1.18.15-session.json'), 'utf8'))
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-t320-'))
    try {
        const s = storeV1('ses_unused', root)
        s.db.exec('DELETE FROM session')
        for (const row of rows.session) {
            s.db.prepare('INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, revert, model, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(row.id, row.project_id, row.parent_id, row.slug, row.directory, row.title, row.version, row.revert, row.model, row.time_created, row.time_updated)
        }
        for (const row of rows.message) s.db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)').run(row.id, row.session_id, row.time_created, row.time_updated, row.data)
        for (const row of rows.part) s.db.prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.message_id, row.session_id, row.time_created, row.time_updated, row.data)
        const read = readSession(s.path, rows.session[0].id)
        if (read.kind !== 'session') throw new Error(read.kind)
        const turns = opencodeTurns(read.messages, read.end)
        // expected from the rows themselves: each `stop` step's completed time, minus the prompt before it
        const messages = rows.message.map((row: { data: string }) => JSON.parse(row.data) as { role: string; finish?: string; time: { created: number; completed?: number } })
        const expected: Array<{ at: string; ms: number } | undefined> = []
        let asked = 0
        for (const message of messages) {
            if (message.role === 'user') { asked = message.time.created; expected.push(undefined); continue }
            if (message.finish === 'stop') expected[expected.length - 1] = { at: new Date(message.time.completed!).toISOString(), ms: message.time.completed! - asked }
        }
        const answers = turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.done)
        expect(answers).toEqual(expected)
        expect(answers.filter(Boolean)).toHaveLength(2)
        expect(answers.at(-1)).toBeUndefined()
        s.db.close()
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
