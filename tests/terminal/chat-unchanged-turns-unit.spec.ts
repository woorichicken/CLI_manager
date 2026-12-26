import { expect, test } from '@playwright/test'
import type { ConversationSnapshot, ConversationTurn } from '../../src/shared/conversation'
import { reuseUnchangedTurns } from '../../src/renderer/src/components/ChatView/useConversation'

function read(): ConversationSnapshot {
    const turns: ConversationTurn[] = [
        { role: 'user', ts: null, parts: [{ kind: 'text', text: 'Run it' }] },
        { role: 'assistant', ts: null, parts: [{ kind: 'tool', name: 'Bash', summary: 'ls', input: '{}', output: '', state: 'pending' }] },
        { role: 'user', ts: null, parts: [{ kind: 'text', text: 'Run it' }] }
    ]
    return { sessionId: 's', agent: 'claude', turns, totalTurns: turns.length, truncated: false, working: true, prompt: null, queued: [], meta: null, revision: 1 }
}

test('chat keeps distinct places for identical words and always delivers the new screen state', () => {
    const before = read()
    const next = { ...read(), revision: 2, working: false }
    const shown = reuseUnchangedTurns(before, next)
    expect(shown).toEqual(next)
    shown.turns.forEach((turn, index) => expect(turn).toBe(before.turns[index]))
    expect(shown.turns[0]).not.toBe(shown.turns[2])
})

test('chat replaces an earlier tool result and changed metadata even when timestamps do not change', () => {
    const before = read()
    const next = read()
    const tool = next.turns[1].parts[0]
    if (tool.kind !== 'tool') throw new Error('Expected a tool')
    tool.output = 'file.txt'
    const shown = reuseUnchangedTurns(before, next)
    expect(shown.turns[1]).toBe(next.turns[1])
    expect(shown.turns[2]).toBe(before.turns[2])
    const updated = structuredClone(next)
    updated.turns[0].via = { kind: 'api' }
    updated.turns[1].done = { at: '2026-12-26T01:00:00Z' }
    expect(reuseUnchangedTurns(shown, updated)).toEqual(updated)
    expect(reuseUnchangedTurns(updated, before)).toEqual(before)
})

test('chat starts fresh when a page moves, a conversation changes or a session comes from another host', () => {
    const before = read()
    for (const change of [{ totalTurns: before.totalTurns + 1 }, { conversationId: 'new' }, { remoteHost: 'other' }, { sessionId: 'other' }]) {
        const next = { ...read(), ...change }
        expect(reuseUnchangedTurns(before, next)).toBe(next)
    }
})

test('chat takes a tool-heavy turn directly while still reusing its neighbors', () => {
    const before = read()
    const tool = before.turns[1].parts[0]
    before.turns[1].parts = Array.from({ length: 500 }, () => ({ ...tool }))
    const next = structuredClone(before)
    const shown = reuseUnchangedTurns(before, next)
    expect(shown.turns[0]).toBe(before.turns[0])
    expect(shown.turns[1]).toBe(next.turns[1])
    expect(shown.turns[2]).toBe(before.turns[2])
    next.turns[1].parts.push({ kind: 'text', text: 'The final answer' })
    expect(reuseUnchangedTurns(before, next)).toEqual(next)
})
