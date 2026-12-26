import { expect, test } from '@playwright/test'
import { answerRepliedTo } from '../../src/renderer/src/components/ChatView/chatLib'
import { answerOpening } from '../../src/renderer/src/components/ChatView/threadTurns'
import { cutQuote, REPLY_HEAD_MAX, REPLY_PICK_MAX } from '../../src/shared/replyTo'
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

const cases = [
    ['inline code', 'Call `callbacks[0](result)` once.'],
    ['selected code', '```ts\nhandlers[type](payload)\n```', 'handlers[type](payload)'],
    ['titled link', 'See [the doc](https://example.org/a "Title") first.'],
    ['file link', 'Fixed in [chatLib.ts](src/renderer/chatLib.ts) and pushed.'],
    ['web link', '[PR #12](https://example.org/pull/12) is open.'],
    ['image', '![shot](/tmp/a.png) is the result.'],
    ['selected words', 'Open [the guide](https://example.org/guide) before release.', 'Open the guide before release.']
]
for (const [name, text, selected] of cases) {
    test('T1773 the quoted answer matches its visible ' + name, () => {
        const at = '2026-12-25T12:00:00.000Z'
        const turn: ConversationTurn = { role: 'assistant', ts: at, parts: [{ kind: 'text', text }] }
        const quote = selected ? cutQuote(selected, REPLY_PICK_MAX) : answerOpening(text, REPLY_HEAD_MAX)
        expect(answerRepliedTo([turn], { at, quote }, true)).toBe(0)
    })
}
