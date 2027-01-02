import { expect, test } from '@playwright/test'
import { PhoneWorkTurns, WORDS_WAIT_MS } from '../../src/main/phone/phoneWork'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { opencodeTurns } from '../../src/main/transcript/opencodeTranscript'
import { workTurnInfo } from '../../src/main/workTurn'
import { lastWordsNow, requestLastWords } from '../../src/renderer/src/hooks/useLastWords'
import { textHookCommand } from '../../src/shared/textHooks'
import type { ConversationSnapshot, ConversationTurn } from '../../src/shared/conversation'
import type { PhoneSessionsResponse } from '../../src/shared/phone'

// The records of Claude Code 2.1.358 (a local fake model), with the fields the app reads.
const at = (n: number): string => new Date(Date.UTC(2027, 0, 1, 0, 0, n)).toISOString()
let last: string | null = null
const line = (n: number, entry: Record<string, unknown>): string => {
    const uuid = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const text = JSON.stringify({ parentUuid: last, uuid, timestamp: at(n), ...entry }) + '\n'
    last = uuid
    return text
}
const person = (n: number, content: string): string => line(n, { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content } })
const answer = (n: number, text: string, stop = 'end_turn'): string => line(n, { type: 'assistant', message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } })
const ended = (n: number): string => line(n, { type: 'system', subtype: 'turn_duration', durationMs: 1000 })
const compaction = (n: number, trigger: 'auto' | 'manual'): string =>
    line(n, { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger } }) +
    line(n + 1, { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } })
const whileAway = (n: number): string => line(n, { type: 'system', subtype: 'informational', tag: 'compacted_while_away', content: 'Compacted while idle, before the prompt cache expired' })
const hook = (n: number): string => line(n, { type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'SessionStart', command: textHookCommand('/Users/someone/.climanager/text-hooks/climanager-text-hooks.sh', 'compact'), content: 'Keep it short' } })
const failed = (n: number): string => line(n, { type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 500' }] } })
const wordless = (n: number): string => line(n, { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'Nothing to add' }] } })
const unknown = (n: number): string => line(n, { type: 'system', subtype: 'informational', content: 'Unknown command: /publsh' })
const typedCompact = (n: number, args = ''): string =>
    line(n, { type: 'user', message: { role: 'user', content: `<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>${args}</command-args>` } }) +
    line(n + 1, { type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' } })

const ANSWER = 'The page is ready. Shall I publish it?'
const done = person(1, 'Make the page') + answer(2, ANSWER) + ended(3)

const seen = (shown: string): object => ({ mac: shown, phone: [{ text: shown, target: shown ? 'conversation' : undefined }] })

/** The words Work shows and the conversation the phone replies to. */
async function work(id: string, agent: string, turns: ConversationTurn[]): Promise<{ mac: string; phone: { text: string; target?: string }[] }> {
    const read = (limit: number): ConversationSnapshot => ({ agent, turns: turns.slice(-limit), work: workTurnInfo(turns, false), draftTarget: 'conversation' }) as unknown as ConversationSnapshot
    const finishedAt = Date.parse(at(3))
    let now = finishedAt
    const phone = new PhoneWorkTurns({
        now: () => now, marks: () => ({ [id]: { at: finishedAt } }), requests: () => [], lastOutputAt: () => finishedAt,
        read: async (_id, limit) => read(limit), target: () => 'conversation', chatVisibility: () => ({}), maskLines: (lines) => lines
    })
    const list = (): ReturnType<PhoneWorkTurns['read']> => phone.read({ sessions: [{ id, state: 'done', agent }], sessionFolders: [] } as unknown as PhoneSessionsResponse, new Set([id]))
    list()
    await new Promise((resolve) => setTimeout(resolve, 0))
    now += WORDS_WAIT_MS
    const { turns: yours, finished } = list()
    const scope = globalThis as unknown as { window?: unknown }
    const before = scope.window
    scope.window = { api: { getConversation: async (_id: string, limit: number) => read(limit) } }
    try {
        const release = requestLastWords({ id, turn: 'ended', version: 'ended' })
        await expect.poll(() => lastWordsNow(id).turn).toBe('ended')
        release()
        return { mac: lastWordsNow(id).words, phone: [...yours, ...finished].map((row) => ({ text: row.text, target: 'target' in row ? row.target : undefined })) }
    } finally {
        scope.window = before
    }
}

for (const { name, text, shown, human } of [
    { name: 'a compaction while the session rested', text: done + compaction(10, 'auto') + whileAway(12), shown: ANSWER, human: 1 },
    { name: 'a typed /compact', text: done + compaction(10, 'manual') + typedCompact(12), shown: ANSWER, human: 1 },
    { name: 'a typed /compact with instructions', text: done + compaction(10, 'manual') + typedCompact(12, 'keep the file names'), shown: ANSWER, human: 1 },
    { name: 'a compaction with a text hook of the app', text: done + compaction(10, 'auto') + hook(12), shown: ANSWER, human: 1 },
    { name: 'a compaction at rest with a text hook of the app', text: done + compaction(10, 'auto') + hook(12) + whileAway(13), shown: ANSWER, human: 1 },
    { name: 'two compactions at rest', text: done + compaction(10, 'auto') + whileAway(12) + compaction(20, 'auto') + whileAway(22), shown: ANSWER, human: 1 },
    { name: 'three typed /compact', text: done + [10, 20, 30].map((n) => compaction(n, 'manual') + typedCompact(n + 2)).join(''), shown: ANSWER, human: 1 },
    { name: 'a failed turn and three typed /compact', text: done + person(6, 'Next') + failed(7) + ended(8) + [10, 20, 30].map((n) => compaction(n, 'manual') + typedCompact(n + 2)).join(''), shown: '', human: 6 },
    { name: 'no compaction', text: done, shown: ANSWER, human: 1 },
    { name: 'a prompt that made the conversation compact before its answer', text: done + person(9, 'Next') + compaction(10, 'auto'), shown: '', human: 9 },
    { name: 'a compaction in the middle of a turn', text: done + person(7, 'Next') + answer(8, 'Looking first', 'tool_use') + compaction(10, 'auto'), shown: '', human: 7 },
    { name: 'words typed after the compaction', text: done + compaction(10, 'auto') + whileAway(12) + person(13, 'Yes, publish it'), shown: '', human: 13 },
    { name: 'a later turn that failed and then compacted', text: done + person(6, 'Next') + failed(7) + ended(8) + compaction(10, 'auto') + whileAway(12), shown: '', human: 6 },
    { name: 'a later turn without words that then compacted', text: done + person(6, 'Next') + wordless(7) + ended(8) + compaction(10, 'auto') + whileAway(12), shown: '', human: 6 },
    { name: 'a mistyped command after a typed /compact', text: done + compaction(10, 'manual') + typedCompact(12) + unknown(20), shown: '', human: 1 },
    { name: 'a mistyped command in the second Claude compacted at rest', text: done + compaction(10, 'auto') + whileAway(12) + unknown(13), shown: '', human: 1 }
]) {
    test(`T2235 Work after ${name} shows ${shown ? 'the finished answer' : 'no older answer'}`, async () => {
        const turns = parseClaudeTranscript(text)
        expect(turns.some((turn) => turn.parts.some((part) => part.kind === 'hook'))).toBe(name.includes('hook'))
        expect(workTurnInfo(turns, false).lastHumanAt).toBe(Date.parse(at(human)))
        expect(await work(`t2235 ${name}`, 'claude', turns)).toEqual(seen(shown))
    })
}

test('T2235 a prompt that ended without an answer after a compaction does not show the answer before it', async () => {
    const turns = parseClaudeTranscript(done + compaction(10, 'auto') + whileAway(12) + person(13, 'Next') + answer(14, '') + ended(15))
    expect(turns.slice(-3).map((turn) => [turn.role, turn.done?.noReply])).toEqual([['user', undefined], ['user', undefined], ['user', true]])
    expect((await work('t2235 no answer', 'claude', turns)).mac).toBe('')
})

test('T2235 OpenCode, which goes on by itself after a compaction, shows no older answer', async () => {
    const step = (n: number, role: string, text: string, data = {}): object => ({ id: `m${n}`, data: { role, time: { created: Date.parse(at(n)), completed: Date.parse(at(n)) }, ...data }, parts: [{ type: 'text', text }] })
    const turns = opencodeTurns([step(1, 'user', 'Make the page'), step(2, 'assistant', ANSWER, { finish: 'stop' }), step(5, 'assistant', 'We made the page.', { summary: true })] as unknown as Parameters<typeof opencodeTurns>[0])
    expect(turns.map((turn) => turn.parts[0].kind)).toEqual(['text', 'text', 'compact'])
    expect(await work('t2235 opencode', 'opencode', turns)).toEqual(seen(''))
})
