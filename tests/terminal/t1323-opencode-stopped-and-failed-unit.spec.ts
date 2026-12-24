import { test, expect } from '@playwright/test'
import { opencodeMeta, opencodeTurns } from '../../src/main/transcript/opencodeTranscript'

/**
 * T1323 — OpenCode in the Chat: a step stopped with Esc records no tokens (all zero, as in the recorded 1.18.15 session),
 * which does not mean that the context is empty; and a step that failed is marked as a failure, like Claude's.
 */

type Messages = Parameters<typeof opencodeTurns>[0]
const NONE = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
const user = (text: string) => ({ id: 'u-' + text, data: { role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text }] })
const step = (text: string, data: object) => ({ id: 's-' + text, data: { role: 'assistant', modelID: 'm', time: { created: 2, completed: 3 }, ...data }, parts: text ? [{ type: 'text', text }] : [] })
const stopped = step('', { tokens: NONE, error: { name: 'MessageAbortedError', data: { message: 'The operation was aborted.' } } })

test('the context stays what the last counted step filled after a step is stopped', () => {
    const messages = [user('one'), step('done', { finish: 'stop', tokens: { ...NONE, input: 1000, output: 50 } }), user('two'), stopped] as unknown as Messages
    expect(opencodeMeta(messages)?.context).toEqual({ used: 1050, window: null })
})

test('a session with nothing counted yet has no context', () => {
    expect(opencodeMeta([user('one'), stopped] as unknown as Messages)?.context).toBeUndefined()
})

test('a failed step is marked as a failure, an answer and a stopped step are not', () => {
    const failed = step('', { tokens: NONE, error: { name: 'APIError', data: { message: 'Rate limit exceeded' } } })
    const flags = (last: object): unknown[] => opencodeTurns([user('one'), step('answer', { finish: 'stop' }), user('two'), last] as unknown as Messages)
        .flatMap((turn) => turn.parts).map((part) => (part.kind === 'text' && part.error === true ? part.text : null)).filter(Boolean)
    expect(flags(stopped)).toEqual([])
    expect(flags(failed)).toEqual([expect.stringContaining('Rate limit exceeded')])
})
