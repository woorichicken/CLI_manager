import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import type { ChatCommand, ChatTransport, ConversationTurn } from '../../src/shared/conversation'
import { cutQuote, joinMessages, splitReply, withReply, type ReplyTo } from '../../src/shared/replyTo'
import { answerRepliedTo, replyPlace } from '../../src/renderer/src/components/ChatView/chatLib'
import { answerOpening } from '../../src/renderer/src/components/ChatView/threadTurns'
import { appendDraft, readDraft, replaceDraft, returnToDraft } from '../../src/renderer/src/components/ChatView/draftStore'
import { draftToTerminal } from '../../src/renderer/src/components/ChatView/draftHandoff'

/**
 * T1120 — b7e9d057, no Electron: a reply to an answer travels as one message (which answer, its words quoted, the
 * person's own) and is taken apart again wherever the Chat shows, saves or takes back a message.
 */

const AT = '2026-12-24T03:05:31.000Z'
const reply: ReplyTo = { at: AT, quote: '당일: 절반만 돌려줍니다.' }

test('T1120 the message says which answer, quotes it, then the words — and comes apart the same', () => {
    const message = withReply(reply, '세 시간 전까지는 전액으로')
    expect(message).toMatch(/^\[Reply\] To your answer of \d{4}-\d\d-\d\d \d\d:\d\d:31 \(UTC[+-]\d\d:\d\d\):\n> 당일: 절반만 돌려줍니다\.\n\n세 시간 전까지는 전액으로$/)
    for (const quote of ['one line', 'first\n\nthird', '> quoted already\n- a list', '  indented\nlast  ']) {
        for (const words of ['', 'fine', 'two\n\nparagraphs', '> my own quote\nand words', '@/tmp/a.png look']) {
            const back = splitReply(withReply({ at: AT, quote }, words))
            expect(back.words, `${quote} | ${words}`).toBe(words)
            expect(back.reply?.at).toBe(AT)
            expect(back.reply?.quote).toBe(quote.split('\n').map((line) => line.trimEnd()).join('\n'))
        }
    }
    expect(splitReply(withReply({ at: null, quote: 'x' }, 'y'))).toEqual({ reply: { at: null, quote: 'x' }, words: 'y' })
    expect(splitReply(message.replace(/\n/g, '\r\n'))).toEqual({ reply, words: '세 시간 전까지는 전액으로' })
})

test('T1120 after a skill, which has to open the message', () => {
    const message = withReply(reply, '/eli5 이걸로', 'after')
    expect(message.startsWith('/eli5 이걸로\n\n[Reply] To your answer of ')).toBe(true)
    expect(splitReply(message)).toEqual({ reply, words: '/eli5 이걸로' })
})

test('T1120 any other message is left as it is', () => {
    for (const text of ['', 'plain', '[Reply] To your answer', '[Reply] To your answer:\nno quote', 'see [Reply] To your answer:\n> x\n\ny', '> quoted\n\nwords', 'words\r\nkept']) {
        expect(splitReply(text)).toEqual({ reply: null, words: text })
    }
})

test('T1120 two drafts in one box keep one quote and lose no words', () => {
    const other: ReplyTo = { at: null, quote: 'another answer' }
    expect(joinMessages('a', 'b')).toBe('a\nb')
    expect(joinMessages('a', '')).toBe('a')
    expect(joinMessages('  ', 'b')).toBe('b')
    expect(splitReply(joinMessages(withReply(reply, 'a'), 'b', '\n\n'))).toEqual({ reply, words: 'a\n\nb' })
    expect(splitReply(joinMessages('a', withReply(reply, 'b')))).toEqual({ reply, words: 'a\nb' })
    const both = splitReply(joinMessages(withReply(reply, 'a'), withReply(other, 'b')))
    expect(both.reply).toEqual(reply)
    expect(both.words).toBe(`a\n${withReply(other, 'b')}`)
})

test('T1120 a long quote is cut, not through an emoji', () => {
    expect(cutQuote('  short ', 10)).toBe('short')
    expect(cutQuote('x'.repeat(400), 300)).toHaveLength(300)
    expect(cutQuote(`${'x'.repeat(8)}😀tail`, 10)).toBe(`${'x'.repeat(8)}…`)
    const answer = '취소 규칙은 **세 줄**이면 충분합니다.\n\n1. **하루 전까지:** 전액\n2. `당일`: [절반](https://a.b)\n\n| a | b |\n|---|---|\n```js\ncode()\n```\n끝'
    expect(answerOpening(answer, 300)).toBe('취소 규칙은 세 줄이면 충분합니다.\n하루 전까지: 전액\n당일: 절반\n끝')
    expect(answerOpening('```js\ncode()\n```', 300)).toContain('code()')
})

test('T1120 where the quote may stand', () => {
    const commands = [
        { name: 'model', description: '', source: 'builtin' },
        { name: 'eli5', description: '', source: 'skill' },
        { name: 'deck', description: '', source: 'skill', trigger: '$' }
    ] as ChatCommand[]
    const places = ['words', '/eli5 this', '  /eli5', '/model opus', '/model', '!ls', ' !ls', '/Users/me/a.md read it', '$deck go', 'then /eli5 it'].map((words) => replyPlace(words, commands))
    expect(places).toEqual(['before', 'after', 'after', null, null, null, null, 'before', 'before', 'before'])
})

const answer = (text: string, ts: string, end?: string): ConversationTurn => ({ role: 'assistant', ts, end_ts: end ?? null, parts: [{ kind: 'text', text }] }) as unknown as ConversationTurn
const said = (text: string): ConversationTurn => ({ role: 'user', ts: '2026-12-24T03:00:00.000Z', parts: [{ kind: 'text', text }] }) as unknown as ConversationTurn

test('T1120 the way back finds that answer, or says it cannot', () => {
    const turns = [said('q'), answer('첫 답: **절반**만', '2026-12-24T03:00:01.000Z', AT.replace('.000', '.420')), said('절반만'), answer('같은 말', '2026-12-24T03:06:00.000Z'), answer('같은 말', '2026-12-24T03:07:00.000Z')]
    expect(answerRepliedTo(turns, { at: AT, quote: 'whatever' })).toBe(1)
    expect(answerRepliedTo(turns, { at: '2026-12-24T03:07:00.000Z', quote: '같은 말' })).toBe(4)
    expect(answerRepliedTo(turns, { at: '2026-12-24T09:00:00.000Z', quote: '절반만' }), 'its time moved: by its words').toBe(1)
    expect(answerRepliedTo(turns, { at: null, quote: '같은 말' }), 'two have them').toBe(-1)
    expect(answerRepliedTo(turns, { at: null, quote: '없는 말' })).toBe(-1)
    expect(answerRepliedTo(turns, { at: null, quote: '…' })).toBe(-1)
})

test('T1120 a draft keeps its quote, and does not leave for the terminal', async () => {
    replaceDraft('s', withReply(reply, 'mine'))
    appendDraft('s', 'queued back')
    expect(splitReply(readDraft('s'))).toEqual({ reply, words: 'mine\nqueued back' })
    returnToDraft('s', 'refused')
    expect(splitReply(readDraft('s'))).toEqual({ reply, words: 'refused\nmine\nqueued back' })
    let placed = 0
    const transport = { placeDraftInTerminal: async () => (placed++, { status: 'placed' }) } as unknown as ChatTransport
    const before = readDraft('s')
    await draftToTerminal(transport, 's')
    expect([placed, readDraft('s')]).toEqual([0, before])
    replaceDraft('s', 'plain')
    await draftToTerminal(transport, 's')
    expect([placed, readDraft('s')]).toEqual([1, ''])
})
