import { expect, test } from '@playwright/test'
import { createCodexTranscriptParser, parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { PhoneWorkTurns, WORDS_WAIT_MS } from '../../src/main/phone/phoneWork'
import { workTurnInfo } from '../../src/main/workTurn'
import { lastWordsNow, requestLastWords } from '../../src/renderer/src/hooks/useLastWords'
import { TURNS_READ } from '../../src/renderer/src/utils/lastWords'
import type { ConversationSnapshot } from '../../src/shared/conversation'
import type { PhoneSessionsResponse } from '../../src/shared/phone'

const at = (n: number): string => new Date(Date.UTC(2026, 9, 1, 0, 0, n)).toISOString()
const line = (n: number, type: string, payload: Record<string, unknown>): string => JSON.stringify({ timestamp: at(n), type, payload }) + '\n'
const started = (n: number, id: string): string => line(n, 'event_msg', { type: 'task_started', turn_id: id })
const ended = (n: number, id: string, last?: string | null): string => line(n, 'event_msg', { type: 'task_complete', turn_id: id, duration_ms: 1000, ...(last === undefined ? {} : { last_agent_message: last }) })
const said = (n: number, role: 'user' | 'assistant', text: string): string => line(n, 'response_item', { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
const thought = (n: number): string => line(n, 'response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Summing up' }] })
const called = (n: number): string => line(n, 'response_item', { type: 'function_call', name: 'shell', call_id: 'c' + n, arguments: '{"command":"ls"}' })
const compacted = (n: number, summary: string): string => line(n, 'compacted', { message: `Another language model started to solve this problem.\n${summary}` })

const SUMMARY = 'Earlier I did the work.'
const answered = started(1, 'a') + said(2, 'user', 'Do it') + said(3, 'assistant', 'The real answer') + ended(4, 'a', 'The real answer')
const manual = started(10, 'b') + said(11, 'assistant', SUMMARY) + compacted(12, SUMMARY) + ended(13, 'b', null)
const answer = (turns: ReturnType<typeof parseCodexTranscript>): string | undefined => {
    const part = turns.findLast((turn) => turn.role === 'assistant')?.parts.findLast((each) => each.kind === 'text')
    return part?.kind === 'text' ? part.text : undefined
}
const words = (text: string): string[] => parseCodexTranscript(text).flatMap((turn) => turn.parts.flatMap((part) => part.kind === 'text' || part.kind === 'compact' ? [`${turn.role} ${part.kind} ${part.text}`] : []))

test.describe('The summary of a Codex /compact is not an answer', () => {
    test('a manual compaction: the answer before it stays the last one, with the time it ended', () => {
        const turns = parseCodexTranscript(answered + manual)
        expect(words(answered + manual)).toEqual(['user text Do it', 'assistant text The real answer', `user compact ${SUMMARY}`])
        expect(turns[1]).toEqual(parseCodexTranscript(answered)[1])
        expect(answer(turns)).toBe('The real answer')
        expect(turns[1]!.done!.at).toBe(at(4))
    })

    test('the same when the lines arrive one at a time, with reasoning and the event copy of the message', () => {
        const event = line(11, 'event_msg', { type: 'agent_message', message: SUMMARY })
        const parser = createCodexTranscriptParser()
        for (const part of (answered + started(10, 'b') + thought(10) + said(11, 'assistant', SUMMARY) + event + compacted(12, SUMMARY) + ended(13, 'b', null)).split('\n')) parser.write(part + '\n')
        expect(answer(parser.snapshot())).toBe('The real answer')
        expect(parser.snapshot().at(-1)!.parts).toEqual([{ kind: 'compact', text: SUMMARY }])
    })

    test('the next task still reads normally after a manual compaction', () => {
        const text = answered + manual + started(14, 'c') + said(15, 'user', 'Next') + said(16, 'assistant', 'Next answer') + ended(17, 'c', 'Next answer')
        expect(words(text)).toEqual(['user text Do it', 'assistant text The real answer', `user compact ${SUMMARY}`, 'user text Next', 'assistant text Next answer'])
    })

    for (const { name, text, kept } of [
        { name: 'right after the answer of the same task', kept: 'The real answer', text: started(1, 'a') + said(2, 'user', 'Do it') + said(3, 'assistant', 'The real answer') + compacted(4, 'The real answer') + ended(5, 'a', 'The real answer') },
        { name: 'in the middle of the work', kept: 'Looking first', text: started(1, 'a') + said(2, 'user', 'Do it') + called(3) + said(4, 'assistant', 'Looking first') + compacted(5, 'Looking first') },
        { name: 'in a task with no prompt that ran a command', kept: 'Kept going', text: answered + started(10, 'b') + called(11) + said(12, 'assistant', 'Kept going') + compacted(13, 'Kept going') + ended(14, 'b', 'Kept going') },
        { name: 'whose words are not that message', kept: 'Another answer', text: answered + started(10, 'b') + said(11, 'assistant', 'Another answer') + compacted(12, SUMMARY) + ended(13, 'b', null) },
        { name: 'with no message of its own', kept: 'The real answer', text: answered + started(10, 'b') + compacted(12, 'The real answer') + ended(13, 'b', null) },
        { name: 'read from the middle of its task', kept: SUMMARY, text: said(11, 'assistant', SUMMARY) + compacted(12, SUMMARY) }
    ]) {
        test(`a compaction ${name} takes no answer away`, () => {
            expect(answer(parseCodexTranscript(text))).toBe(kept)
            expect(words(text).filter((word) => word.includes(' compact '))).toEqual([])
        })
    }
})

test('an answer in an already completed task stays visible', () => {
    const text = answered + started(10, 'b') + said(11, 'assistant', 'Resumed answer') +
        ended(12, 'b', 'Resumed answer') + compacted(13, 'Resumed answer')
    expect(answer(parseCodexTranscript(text))).toBe('Resumed answer')
})

test('an earlier tool output and a marked final answer each keep a promptless answer', () => {
    const result = line(11, 'response_item', { type: 'function_call_output', call_id: 'earlier', output: 'Done' })
    const final = line(12, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Resumed answer' }] })
    for (const block of [result + said(12, 'assistant', 'Resumed answer'), final]) {
        const work = answered + started(10, 'b') + block + compacted(13, 'Resumed answer') + ended(14, 'b', null)
        expect(answer(parseCodexTranscript(work))).toBe('Resumed answer')
    }
})


test('a task that still owes its completion record does not fold on the compacted line alone', () => {
    const unfinished = answered + started(10, 'b') + said(11, 'assistant', SUMMARY) + compacted(12, SUMMARY)
    expect(words(unfinished)).toEqual(['user text Do it', 'assistant text The real answer', 'assistant text ' + SUMMARY])
    expect(words(unfinished + ended(13, 'b', 'A resumed task finished'))).toEqual(words(unfinished))
})

test('a message written after compaction stays an answer even when it repeats the summary', () => {
    const work = answered + started(10, 'b') + compacted(11, SUMMARY) + said(12, 'assistant', SUMMARY)
    const parser = createCodexTranscriptParser()
    parser.write(work)
    const end = ended(13, 'b', null)
    expect(answer(parser.snapshot(end))).toBe(SUMMARY)
    parser.write(end)
    expect(answer(parser.snapshot())).toBe(SUMMARY)
    expect(words(work + end)).toEqual([...words(answered), 'assistant text ' + SUMMARY])
})

const asked = answered + started(5, 'n') + said(6, 'user', 'Next')
const stopped = line(7, 'event_msg', { type: 'turn_aborted', turn_id: 'n', reason: 'interrupted' })
const failed = line(7, 'event_msg', { type: 'error', message: 'The server is overloaded.' }) + ended(8, 'n', null)
const silent = line(7, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '' }] }) + ended(8, 'n', null)
const onlyProgress = line(7, 'response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Looking into it' }] }) + ended(8, 'n', 'Looking into it')
const again = manual.replaceAll('"b"', '"b2"')

for (const { name, agent, text, shown } of [
    { name: 'a manual Codex compaction', agent: 'codex', text: answered + manual, shown: 'The real answer' },
    { name: 'four compactions in a row', agent: 'codex', text: answered + manual + again + again + again, shown: 'The real answer' },
    { name: 'a compaction that follows a stopped request', agent: 'codex', text: asked + stopped + manual, shown: SUMMARY },
    { name: 'a compaction that follows a failed request', agent: 'codex', text: asked + failed + manual, shown: SUMMARY },
    { name: 'a compaction that follows a request with no reply', agent: 'codex', text: asked + silent + manual, shown: SUMMARY },
    { name: 'a compaction that follows a request with only a progress note', agent: 'codex', text: asked + onlyProgress + manual, shown: SUMMARY },
    { name: 'two compactions that follow a stopped request', agent: 'codex', text: asked + stopped + manual + again, shown: SUMMARY },
    { name: 'a prompt whose answer is not in the record yet', agent: 'codex', text: answered + started(10, 'b') + said(11, 'user', 'Next'), shown: '' },
    { name: 'a compact row of Claude after a finished answer', agent: 'claude', text: answered + manual, shown: 'The real answer' }
]) {
    test(`Work after ${name} shows ${shown === SUMMARY ? 'its summary' : shown ? 'the answer before it' : 'no older answer'}`, async () => {
        const turns = parseCodexTranscript(text)
        const snapshot = { agent, turns: turns.slice(-TURNS_READ), work: workTurnInfo(turns, false), draftTarget: 'conversation' } as unknown as ConversationSnapshot
        const id = `t2202 ${name}`
        const ended = Date.parse(at(13))
        let now = ended
        const phone = new PhoneWorkTurns({
            now: () => now, marks: () => ({ [id]: { at: ended } }), requests: () => [], lastOutputAt: () => ended,
            read: async () => snapshot, target: () => 'conversation', chatVisibility: () => ({}), maskLines: (lines) => lines
        })
        const list = (): ReturnType<PhoneWorkTurns['read']> => phone.read({ sessions: [{ id, state: 'done', agent }], sessionFolders: [] } as unknown as PhoneSessionsResponse, new Set([id]))
        list()
        await new Promise((resolve) => setTimeout(resolve, 0))
        now += WORDS_WAIT_MS
        const rows = [...list().turns, ...list().finished].map((row) => ({ text: row.text, target: 'target' in row ? row.target : undefined }))
        expect(rows).toEqual([{ text: shown, target: shown ? 'conversation' : undefined }])

        const scope = globalThis as unknown as { window?: unknown }
        const before = scope.window
        scope.window = { api: { getConversation: async () => snapshot } }
        try {
            const release = requestLastWords({ id, turn: 'ended', version: 'ended' })
            await expect.poll(() => lastWordsNow(id).turn).toBe('ended')
            expect(lastWordsNow(id).words).toBe(shown)
            release()
        } finally {
            scope.window = before
        }
    })
}
