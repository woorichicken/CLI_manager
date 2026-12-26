import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import type { ChatCommand, ChatTransport } from '../../src/shared/conversation'
import { joinMessages, SKILL_CHARS_MAX, splitReply, withQuotes, withSkillQuotes, type FileComment, type ReplyTo } from '../../src/shared/replyTo'
import { replyMessage } from '../../src/renderer/src/components/ChatView/chatLib'
import { appendDraft, commentInDraft, readDraft, replaceDraft } from '../../src/renderer/src/components/ChatView/draftStore'
import { draftToTerminal } from '../../src/renderer/src/components/ChatView/draftHandoff'
import { claudeCommandEcho } from '../../src/main/transcript/skillActivity'

/**
 * T1581 — 4ca8bede, no Electron: a comment on words picked in a file travels as one message (the file's path, the heading
 * over the words, the words quoted, the person's own) and comes apart again, alone and together with a reply's quote.
 */

const comment: FileComment = { path: '/work/shop/docs/환불-정책.md', section: '처리', quote: '신청을 확인한 뒤 영업일 3일 안에 돌려드립니다.' }
const reply: ReplyTo = { at: '2026-12-24T03:05:31.000Z', quote: '당일: 절반만 돌려줍니다.' }
const LONG = 'word '.repeat(300).trim()

test('T1581 the message names the file and its section, quotes the words, then says the person\'s', () => {
    expect(withQuotes({ comment }, '5일로 바꿔 주세요')).toBe('[Comment] On this part of "/work/shop/docs/환불-정책.md" (under "처리"):\n> 신청을 확인한 뒤 영업일 3일 안에 돌려드립니다.\n\n5일로 바꿔 주세요')
    expect(withQuotes({ comment: { ...comment, section: null } }, 'x')).toMatch(/^\[Comment\] On this part of "\/work\/shop\/docs\/환불-정책\.md":\n/)
})

test('T1581 it comes apart the same: any path, any quote, with a reply or without', () => {
    const paths = ['/a/b.md', '~/notes/plan.md', 'docs/a b (1): "draft".md', '/tmp/back\\slash.md', '/work/자모.md'.normalize('NFD')]
    for (const path of paths) {
        for (const quote of ['one line', 'first\n\nthird', '- a list\n> quoted already', '[Reply] To your answer:']) {
            for (const words of ['', 'fine', 'two\n\nparagraphs', '> my own quote\nand words', '$deck go']) {
                for (const answered of [null, reply]) {
                    const made: FileComment = { path, section: 'A "b": (c)', quote }
                    expect(splitReply(withQuotes({ reply: answered, comment: made }, words)), `${path} | ${quote} | ${words}`).toEqual({ reply: answered, comment: made, words })
                }
            }
        }
    }
    const windows = withQuotes({ reply, comment }, '좋아').replace(/\n/g, '\r\n')
    expect(splitReply(windows)).toEqual({ reply, comment, words: '좋아' })
})

test('T1581 words that only look like one are left as they are', () => {
    for (const text of ['[Comment] On this part of', '[Comment] On this part of "a.md"', '[Comment] On this part of "a.md":\nno quote', '[Comment] On this part of a.md:\n> x\n\ny', 'see [Comment] On this part of "a.md":\n> x\n\ny']) {
        expect(splitReply(text)).toEqual({ reply: null, words: text })
    }
})

test('T1581 after a skill: a line for each quote, in what Claude Code still runs', () => {
    for (const quotes of [{ comment }, { reply, comment }, { reply, comment: { ...comment, quote: LONG } }, { reply: { ...reply, quote: LONG }, comment: { ...comment, quote: LONG } }]) {
        const message = withSkillQuotes(quotes, '/eli5 이걸로')!
        expect(message.startsWith('/eli5 이걸로\n[Comment] On this part of "/work/shop/docs/환불-정책.md"')).toBe(true)
        expect(message.split('\n').length).toBeLessThanOrEqual(3)
        expect(message.length).toBeLessThanOrEqual(SKILL_CHARS_MAX)
        const back = splitReply(message)
        expect(back.words).toBe('/eli5 이걸로')
        expect(back.comment).toMatchObject({ path: comment.path, section: '처리' })
        expect(Boolean(back.reply)).toBe('reply' in quotes)
    }
    expect(withSkillQuotes({ comment }, '/eli5 a\nb\nc'), 'no line left').toBeNull()
    expect(withSkillQuotes({ reply, comment }, '/eli5 a\nb'), 'one line for two quotes').toBeNull()
    expect(withSkillQuotes({ comment: { ...comment, quote: LONG } }, `/eli5 ${'x'.repeat(690)}`), 'no room left').toBeNull()
    const [words, block] = withSkillQuotes({ comment }, '/eli5')!.split('\n')
    const echo = claudeCommandEcho(`<command-message>eli5</command-message>\n<command-name>${words}</command-name>\n<command-args>${block}</command-args>`)
    expect(splitReply(echo!.text), 'a bare skill as Claude Code records it').toEqual({ reply: null, comment, words: '/eli5' })
})

test('T1581 what goes to each agent', () => {
    const commands = [
        { name: 'model', description: '', source: 'builtin' },
        { name: 'eli5', description: '', source: 'skill' },
        { name: 'deck', description: '', source: 'skill', trigger: '$' }
    ] as ChatCommand[]
    const from = (words: string, shortSkills = true): ReturnType<typeof replyMessage> => replyMessage({ comment }, words, { commands, commandNotice: null, shortSkills, agentName: 'Claude' })
    expect(from('좋아')).toEqual({ text: withQuotes({ comment }, '좋아') })
    expect(from('/eli5 이걸로')).toEqual({ text: withSkillQuotes({ comment }, '/eli5 이걸로') })
    expect(from('/eli5 이걸로', false)).toEqual({ text: withQuotes({ comment }, '/eli5 이걸로', 'after') })
    expect(splitReply(withQuotes({ reply, comment }, '/eli5 하나\n둘\n셋\n넷', 'after'))).toEqual({ reply, comment, words: '/eli5 하나\n둘\n셋\n넷' })
    expect(from('$deck go', false), 'Codex').toEqual({ text: withQuotes({ comment }, '$deck go') })
    for (const words of ['/model opus', '!ls']) expect(from(words)).toEqual({ refused: expect.stringContaining('take the quote off') })
})

test('T1581 in the box: the words and a reply\'s quote stay, another place in a file takes the first one\'s', () => {
    replaceDraft('s', 'half written')
    commentInDraft('s', comment)
    expect(splitReply(readDraft('s'))).toEqual({ reply: null, comment, words: 'half written' })
    replaceDraft('s', withQuotes({ reply }, 'half written'))
    commentInDraft('s', comment)
    const next: FileComment = { path: '/work/other.md', section: null, quote: 'elsewhere' }
    commentInDraft('s', next)
    expect(splitReply(readDraft('s'))).toEqual({ reply, comment: next, words: 'half written' })
    appendDraft('s', 'queued back')
    expect(splitReply(readDraft('s'))).toEqual({ reply, comment: next, words: 'half written\nqueued back' })
})

test('T1581 two messages in one box keep one quote of a kind and lose no words', () => {
    const other: FileComment = { path: '/b.md', section: null, quote: 'other' }
    expect(splitReply(joinMessages(withQuotes({ comment }, 'a'), withQuotes({ reply }, 'b')))).toEqual({ reply, comment, words: 'a\nb' })
    const both = splitReply(joinMessages(withQuotes({ comment }, 'a'), withQuotes({ comment: other }, 'b')))
    expect(both).toEqual({ reply: null, comment, words: `a\n${withQuotes({ comment: other }, 'b')}` })
    const half = splitReply(joinMessages(withQuotes({ comment }, 'a'), withQuotes({ reply, comment: other }, 'b')))
    expect(half).toEqual({ reply, comment, words: `a\n${withQuotes({ comment: other }, 'b')}` })
})

test('T1581 it does not leave for the terminal', async () => {
    let placed = 0
    const transport = { placeDraftInTerminal: async () => (placed++, { status: 'placed' }) } as unknown as ChatTransport
    replaceDraft('s', withQuotes({ comment }, 'mine'))
    const before = readDraft('s')
    await draftToTerminal(transport, 's')
    expect([placed, readDraft('s')]).toEqual([0, before])
})
