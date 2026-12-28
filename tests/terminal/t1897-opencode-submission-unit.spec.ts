import { expect, test } from '@playwright/test'
import { SUBMISSION_COVERED, type ConversationSnapshot, type ConversationTurn, type ToolPart } from '../../src/shared/conversation'
import { coveredSubmission, recordedQuestion } from '../../src/renderer/src/components/ChatView/openCodeSubmission'

const user: ConversationTurn = { role: 'user', ts: '2026-01-01T01:00:00Z', parts: [{ kind: 'text', text: 'question' }] }
const tool: ToolPart = { kind: 'tool', name: 'question', state: 'ok', input: '{}', output: 'Red', summary: 'question' }
const reply: ConversationTurn = { role: 'assistant', ts: '2026-01-01T01:00:01Z', parts: [tool] }
const before: ConversationSnapshot = {
    sessionId: 'one', remoteHost: 'other-mac', draftTarget: 'target', agent: 'opencode', totalTurns: 20,
    turns: [{ ...user, ts: '2026-01-01T00:00:00Z' }, { ...reply, ts: '2026-01-01T00:00:01Z' }],
    working: false, truncated: false, prompt: null, queued: [], revision: 1, meta: null
}
const after = { ...before, totalTurns: 22, turns: [...before.turns, user, reply] }
const notice = `${SUBMISSION_COVERED} Part of it was already typed; read the screen before sending again.`
const sent = coveredSubmission(notice, 'question', before)!

test('T1897 a delayed remote OpenCode transcript confirms a repeated phone message and its question', () => {
    expect(recordedQuestion(sent, before)).toBe(false)
    expect(recordedQuestion(sent, { ...after, turns: [...before.turns, user, { ...reply, parts: [{ ...tool, state: 'pending' }] }] })).toBe(true)
    expect(recordedQuestion(sent, after)).toBe(true)
})

test('T1897 an unrelated warning or an uncertain OpenCode question stays visible', () => {
    expect(coveredSubmission('Other error', 'question', before)).toBeUndefined()
    expect(coveredSubmission(SUBMISSION_COVERED, 'question', { ...before, catchingUpWith: 'other-mac' })).toBeUndefined()
    const changes: Partial<ConversationSnapshot>[] = [
        { sessionId: 'two' }, { remoteHost: 'other' }, { draftTarget: 'other' }, { agent: 'claude' },
        { catchingUpWith: 'other-mac' }, { unavailable: 'read-failed' }, { truncated: true }, { totalTurns: 24 },
        { turns: [user, reply] },
        { turns: [...before.turns, { ...user, via: { kind: 'api' } }, reply] },
        { turns: [...before.turns, { ...user, ts: before.turns[0].ts }, reply] },
        { turns: [...before.turns, { ...user, parts: [{ kind: 'text', text: 'question ' }] }, reply] },
        { turns: [...before.turns, { ...user, parts: [...user.parts, ...user.parts] }, reply] },
        { turns: [...before.turns, user, { ...reply, parts: [{ ...tool, name: 'bash' }] }] }
    ]
    for (const change of changes) expect(recordedQuestion(sent, { ...after, ...change })).toBe(false)
})
