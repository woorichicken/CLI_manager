import { expect, test } from '@playwright/test'
import { answerRepliedTo } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

test('T1773 a quote identifies one answer by its time and words', () => {
    const at = '2026-12-25T12:00:00.000Z'
    const answer = (text: string): ConversationTurn => ({ role: 'assistant', ts: at, parts: [{ kind: 'text', text }] })
    const reply = { at, quote: 'the right answer' }
    const other = answer('another answer')
    const exact = answer('Here is **the right answer**.')
    for (const whole of [true, false]) {
        expect(answerRepliedTo([other], reply, whole)).toBe(-1)
        expect(answerRepliedTo([exact], reply, whole)).toBe(0)
        expect(answerRepliedTo([other, exact], reply, whole)).toBe(1)
        expect(answerRepliedTo([exact, exact], reply, whole)).toBe(-1)
    }
})
