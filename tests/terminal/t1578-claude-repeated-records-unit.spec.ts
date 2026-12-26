import { expect, test } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ApiInputLog } from '../../src/main/ApiInputLog'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { createClaudeTranscriptParser, parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import type { ConversationTurn } from '../../src/shared/conversation'
import { findStarredTurn, wordsOf } from '../../src/shared/stars'
import { replyForThread } from '../../src/renderer/src/components/ChatView/threadTurns'
import { groupThreadsByTurn, threadsForTurn } from '../../src/renderer/src/components/ChatView/threadGroups'

const textOf = (turn: ConversationTurn): string[] => turn.parts.flatMap((part) => part.kind === 'text' ? [part.text] : [])

const START = Date.UTC(2026, 11, 25, 1)
const at = (seconds: number): string => new Date(START + 1000 * seconds).toISOString()
const SESSION = '00000000-0000-4000-8000-000000001578'
const lines = (...records: object[]): string => records.map((record) => JSON.stringify(record)).join('\n') + '\n'
const user = (uuid: string, parentUuid: string | null, seconds: number, content: string | object[]) =>
    ({ uuid, parentUuid, timestamp: at(seconds), type: 'user', message: { role: 'user', content } })
const answer = (uuid: string, parentUuid: string, seconds: number, content: string | object[]) =>
    ({ uuid, parentUuid, timestamp: at(seconds), type: 'assistant',
        message: { role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
            stop_reason: typeof content === 'string' ? 'end_turn' : 'tool_use' } })

test('T1578 repeated Claude UUIDs leave one marked report and one copy of each person prompt', () => {
    const report = user('report', null, 1, 'A synthetic report from another session.')
    const person = user('person-first', report.uuid, 3, 'Please check again.')
    const turns = parseClaudeTranscript(lines(
        report, answer('reported', report.uuid, 2, 'Report read.'), { ...report, parentUuid: 'reported' },
        person, answer('checked', person.uuid, 4, 'Checked.'), { ...person, parentUuid: 'checked' },
        user('person-second', 'person-first', 5, 'Please check again.')
    ))
    const log = new ApiInputLog(null)
    log.note('session', String(report.message.content), { callerId: 'lead', callerName: 'Test lead' }, START)
    expect(log.mark('session', turns).filter((turn) => turn.role === 'user').map((turn) => [textOf(turn).join(''), turn.via?.from])).toEqual([
        ['A synthetic report from another session.', 'Test lead'],
        ['Please check again.', undefined],
        ['Please check again.', undefined]
    ])
})

test('T1578 incrementally replaying assistant and result UUIDs keeps the original parts and their order', () => {
    const prompt = user('start', null, 1, 'Inspect the sample.')
    const call = answer('call', prompt.uuid, 2, [
        { type: 'text', text: 'Checking the sample.' },
        { type: 'tool_use', name: 'Read', id: 'toolu_sample', input: { file_path: 'sample.txt' } }
    ])
    const result = user('result', call.uuid, 3, [{ type: 'tool_result', tool_use_id: 'toolu_sample', content: 'sample value' }])
    const finished = answer('finished', result.uuid, 4, 'The sample is ready.')
    const parser = createClaudeTranscriptParser()
    parser.write(lines(prompt, call, result, finished))
    const before = parser.snapshot()
    expect(before[1].parts).toContainEqual(expect.objectContaining({ kind: 'tool', output: 'sample value', state: 'ok' }))
    const replays = lines({ ...call, parentUuid: finished.uuid, message: { ...call.message, usage: { output_tokens: 120 } } },
        { ...result, parentUuid: call.uuid }, { ...finished, parentUuid: result.uuid })
    expect(parser.snapshot(replays.trimEnd())).toEqual(before)
    expect(parser.snapshot()).toEqual(before)
    parser.write(replays)
    expect(parser.snapshot()).toEqual(before)
})

test('T1578 the live reader keeps intervening work across a duplicate with an older parent, and still follows a rewind', () => {
    const home = mkdtempSync(join(tmpdir(), 'climanager-t1578-'))
    try {
        const project = join(home, 'projects', 'fixture')
        mkdirSync(project, { recursive: true })
        const file = join(project, `${SESSION}.jsonl`)
        const read = () => new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home })
        const warm = read()
        const first = user('first', null, 1, 'Start the sample.')
        const ready = answer('ready', first.uuid, 2, 'Ready.')
        const report = user('report', ready.uuid, 3, 'The sample is available.')
        const response = answer('response', report.uuid, 4, 'The sample was read.')
        writeFileSync(file, lines(first, ready, report, response))
        const before = warm.read('session', 'claude', SESSION)!.turns
        appendFileSync(file, lines({ ...report, parentUuid: null }))
        expect(warm.read('session', 'claude', SESSION)!.turns).toEqual(before)
        const follow = user('follow', report.uuid, 5, 'Confirm the next step.')
        appendFileSync(file, lines(follow, answer('confirmed', follow.uuid, 6, 'Confirmed.')))
        const wanted = [...before.flatMap(textOf), 'Confirm the next step.', 'Confirmed.']
        expect(warm.read('session', 'claude', SESSION)!.turns.flatMap(textOf)).toEqual(wanted)
        expect(read().read('session', 'claude', SESSION)!.turns.flatMap(textOf)).toEqual(wanted)
        const rewind = user('rewind', ready.uuid, 7, 'Take the other route.')
        appendFileSync(file, lines(rewind, answer('rewound', rewind.uuid, 8, 'Other route taken.')))
        expect(warm.read('session', 'claude', SESSION)!.turns.flatMap(textOf)).toEqual([
            'Start the sample.', 'Ready.', 'Take the other route.', 'Other route taken.'
        ])
    } finally {
        rmSync(home, { recursive: true, force: true })
    }
})

test('T1578 saved stars and threads still find the same answer after an earlier duplicate is removed', () => {
    const turns = parseClaudeTranscript(lines(
        user('first', null, 1, 'Start the sample.'),
        answer('ready', 'first', 2, 'Ready.'),
        user('next', 'ready', 3, 'Finish the sample.'),
        answer('finished', 'next', 4, 'The sample is finished.')
    ))
    const reply = turns[turns.length - 1]
    const snapshot = { turns, totalTurns: turns.length, truncated: false, agent: 'claude' as const }
    const anchor = { turnTs: reply.ts, turnIndex: turns.length }
    expect(findStarredTurn({ ...anchor, role: reply.role, words: wordsOf(reply) }, snapshot)).toBe(turns.length - 1)
    expect(replyForThread(snapshot, anchor)).toBe(reply)
    const thread = { ...anchor, childId: 'child', name: 'Sample thread', forkedAt: START, status: 'idle' as const, lastActivityAt: START }
    const groups = groupThreadsByTurn([thread], undefined, snapshot)
    expect(threadsForTurn(groups, reply.ts, turns.length - 1)?.map((row) => row.childId)).toEqual(['child'])
    expect(threadsForTurn(groups, reply.ts, turns.length)).toBeUndefined()
    expect(thread.turnIndex).toBe(turns.length)
    expect(replyForThread({ ...snapshot, agent: 'codex' }, anchor)).toBeUndefined()
    expect(replyForThread(snapshot, { ...anchor, turnIndex: 1 })).toBeUndefined()
    expect(replyForThread({ ...snapshot, truncated: true }, anchor)).toBeUndefined()
    expect(replyForThread({ ...snapshot, turns: turns.slice(1) }, anchor)).toBeUndefined()
    expect(replyForThread({ ...snapshot, turns: [reply, ...turns], totalTurns: turns.length + 1 }, {
        ...anchor, turnIndex: turns.length + 1
    })).toBeUndefined()
})
