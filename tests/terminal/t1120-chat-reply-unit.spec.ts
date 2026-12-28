import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChatCommand, ChatTransport, ConversationTurn } from '../../src/shared/conversation'
import { cutQuote, joinMessages, SKILL_CHARS_MAX, splitReply, withQuotes, withReply, withSkillQuotes, type ReplyTo } from '../../src/shared/replyTo'
import { replyTurnIndex, replyMessage, replyPlace } from '../../src/renderer/src/components/ChatView/chatLib'
import { answerOpening } from '../../src/renderer/src/components/ChatView/threadTurns'
import { appendDraft, readDraft, replaceDraft, returnToDraft } from '../../src/renderer/src/components/ChatView/draftStore'
import { claudeCommandEcho } from '../../src/main/transcript/skillActivity'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'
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

test('T1120 after a skill, which has to open the message: one line, cut to what Claude Code still runs', () => {
    const answered: ReplyTo = { at: AT, quote: '하루 전: 전액\n\n- 당일: 절반' }
    for (const words of ['/eli5', '/eli5 이걸로', '/eli5 이걸로\n표도 같이']) {
        const message = withSkillQuotes({ reply: answered }, words)!
        expect(message.startsWith(`${words}\n[Reply] To your answer of `)).toBe(true)
        expect(message.split('\n').length).toBeLessThanOrEqual(3)
        expect(splitReply(message)).toEqual({ reply: { at: AT, quote: '하루 전: 전액 - 당일: 절반' }, words })
    }
    const long = withSkillQuotes({ reply: { at: AT, quote: 'word '.repeat(300) } }, '/eli5 이걸로')!
    expect(long.length).toBeLessThanOrEqual(SKILL_CHARS_MAX)
    expect(long.length).toBeGreaterThan(SKILL_CHARS_MAX - 10)
    expect(splitReply(long).reply?.quote).toMatch(/^word word .*…$/)
    expect(withSkillQuotes({ reply: answered }, '/eli5 a\nb\nc'), 'no line left for the quote').toBeNull()
    expect(withSkillQuotes({ reply: { at: AT, quote: 'word '.repeat(300) } }, `/eli5 ${'x'.repeat(710)}`), 'no room left').toBeNull()
    expect(splitReply('/eli5 see\n[Reply] To your answer: > x\nand more')).toEqual({ reply: null, words: '/eli5 see\n[Reply] To your answer: > x\nand more' })
})

test('T1120 the mock Claude runs a skill with its quote, and takes one more line for pasted words', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1120-'))
    try {
        const record = path.join(dir, 'talk.jsonl')
        const spec = path.join(dir, 'spec.json')
        const send = (text: string): unknown[] => [['write', `\x1b[200~${text}\x1b[201~`], ['write', '\r'], ['wait', 0.6]]
        const messages = [withSkillQuotes({ reply }, '/eli5 이걸로\n표도')!, '/eli5 이걸로\n\n[Reply] To your answer:\n> 당일', withReply(reply, '좋아')]
        fs.writeFileSync(spec, JSON.stringify({
            argv: [process.execPath, path.join(__dirname, '../../scripts/mock-cli/chat-mock.cjs'), '--transcript', record, '--work-ms', '100'],
            env: { ...process.env, TERM: 'xterm-256color' }, steps: [['wait', 0.8], ...messages.flatMap(send)]
        }))
        execFileSync('python3', [path.join(__dirname, 'fixtures/pty-drive.py'), spec])
        const sent = fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { type: string; isMeta?: boolean; message: { content: unknown } })
            .filter((row) => row.type === 'user' && !row.isMeta).map((row) => String(row.message.content))
        expect(sent).toHaveLength(3)
        expect(sent[0]).toContain('<command-name>/eli5</command-name>')
        expect(sent[0]).toContain('[Reply] To your answer of ')
        expect(sent[1]).toMatch(/^\n\n<pasted_content id="[0-9a-f]+">\n\/eli5 이걸로\n/)
        expect(splitReply(unwrapPastes(sent[2]))).toEqual({ reply, words: '좋아' })
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('T1120 a bare skill as Claude Code records it still shows its quote apart', () => {
    const [words, block] = withSkillQuotes({ reply }, '/eli5')!.split('\n')
    const echo = claudeCommandEcho(`<command-message>eli5</command-message>\n<command-name>${words}</command-name>\n<command-args>${block}</command-args>`)
    expect(splitReply(echo!.text)).toEqual({ reply, words: '/eli5' })
    expect(splitReply('/eli5 see [Reply] To your answer: > x').reply).toBeNull()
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

test('T1120 what goes to each agent, and why it does not', () => {
    const commands = [
        { name: 'model', description: '', source: 'builtin' },
        { name: 'pitch-deck', description: '', source: 'skill' }
    ] as ChatCommand[]
    const long: ReplyTo = { at: AT, quote: 'word '.repeat(280).trim() }
    const from = (words: string, given: Partial<Parameters<typeof replyMessage>[2]> = {}, to = reply) =>
        replyMessage({ reply: to }, words, { commands, commandNotice: null, shortSkills: true, agentName: 'Claude', ...given })

    expect(from('/pitch-deck 하나\n둘\n셋')).toEqual({ refused: expect.stringMatching(/^\/pitch-deck runs only from 3 lines/) })
    for (const words of ['/pitch-deck', '/pitch-deck 하나\n둘\n셋\n넷']) {
        const agy = from(words, { shortSkills: false, agentName: 'Antigravity' }, long)
        expect(agy, 'no such limit there: whole').toEqual({ text: withReply(long, words, 'after') })
        expect(splitReply((agy as { text: string }).text)).toEqual({ reply: long, words })
    }

    const reading = { commands: commands.slice(0, 1), commandNotice: 'Reading skills on Mini…' }
    expect(from('/pitch-deck 쉽게', reading)).toEqual({ refused: 'Reading skills on Mini… Send it again, or take the quote off (✕).' })
    expect(from('/model opus', reading)).toEqual({ refused: expect.stringMatching(/^\/model runs without a quote/) })
    expect(from('/pitch-deck 쉽게', { ...reading, commands })).toEqual({ text: withSkillQuotes({ reply }, '/pitch-deck 쉽게') })
    for (const words of ['좋아', '/Users/me/a.md 읽어 줘', 'then /pitch-deck']) expect(from(words, reading)).toEqual({ text: withReply(reply, words) })
    const opencode = { commands: [], shortSkills: false, agentName: 'OpenCode' }
    expect(from('/compact', opencode)).toEqual({ refused: "/compact may be a command of OpenCode's — take the quote off (✕) to send it." })
    expect(from('/Users/me/a.md 읽어 줘', opencode)).toEqual({ text: withReply(reply, '/Users/me/a.md 읽어 줘') })
    expect(from('/pitch-deck', { commands: null })).toEqual({ refused: "Reading Claude's commands… send it again." })
    expect(from('좋아', { commands: null })).toEqual({ text: withReply(reply, '좋아') })
})

const answer = (text: string, ts: string, end?: string): ConversationTurn => ({ role: 'assistant', ts, end_ts: end ?? null, parts: [{ kind: 'text', text }] }) as unknown as ConversationTurn
const said = (text: string): ConversationTurn => ({ role: 'user', ts: '2026-12-24T03:00:00.000Z', parts: [{ kind: 'text', text }] }) as unknown as ConversationTurn

test('T1120 the way back finds that answer, or says it cannot', () => {
    const turns = [said('q'), answer('첫 답: **절반**만', '2026-12-24T03:00:01.000Z', AT.replace('.000', '.420')), said('절반만'), answer('같은 말', '2026-12-24T03:06:00.000Z'), answer('같은 말', '2026-12-24T03:07:00.000Z')]
    expect(replyTurnIndex(turns, { at: AT, quote: 'whatever' }, false)).toBe(-1)
    expect(replyTurnIndex(turns, { at: '2026-12-24T03:07:00.000Z', quote: '같은 말' }, false)).toBe(4)
    for (const whole of [true, false]) {
        expect(replyTurnIndex(turns, { at: '2026-12-24T03:02:00.000Z', quote: '첫 답' }, whole), 'picked while it was still being given').toBe(1)
        expect(replyTurnIndex(turns, { at: '2026-12-24T09:00:00.000Z', quote: '절반만' }, whole), 'an answer gone since (rewound): not another with its words').toBe(-1)
    }
    const sameSecond = [answer('네.', '2026-12-24T04:00:00.100Z'), answer('아니요.', '2026-12-24T04:00:00.700Z')]
    expect(replyTurnIndex(sameSecond, { at: '2026-12-24T04:00:00.000Z', quote: '아니요.' }, false)).toBe(1)
    expect(replyTurnIndex(turns, { at: null, quote: '절반만' }, true)).toBe(1)
    expect(replyTurnIndex(turns, { at: null, quote: '절반만' }, false), 'another may have them further back').toBe(-1)
    expect(replyTurnIndex(turns, { at: null, quote: '같은 말' }, true), 'two have them').toBe(-1)
    expect(replyTurnIndex(turns, { at: null, quote: '없는 말' }, true)).toBe(-1)
    expect(replyTurnIndex(turns, { at: null, quote: '…' }, true)).toBe(-1)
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

test('T1895 my message keeps its own header through drafts, file quotes and skills', () => {
    const mine: ReplyTo = { target: 'user', at: AT, quote: 'Check the date picker' }
    const comment = { path: 'notes.md', section: null, quote: 'Only future dates' }
    const message = withQuotes({ reply: mine, comment }, 'Include tomorrow')
    expect(message).toMatch(/^\[Reply\] To my message of .*:\n> Check the date picker\n/)
    expect(splitReply(message)).toEqual({ reply: mine, comment, words: 'Include tomorrow' })
    expect(splitReply(withQuotes({ reply: mine }, '/eli5 dates', 'after'))).toEqual({ reply: mine, words: '/eli5 dates' })
    const skill = withSkillQuotes({ reply: mine, comment }, '/eli5 dates')!
    expect(skill.split('\n')).toHaveLength(3)
    expect(splitReply(skill)).toEqual({ reply: mine, comment, words: '/eli5 dates' })
    const flattened = withSkillQuotes({ reply: mine }, '/eli5')!.replace('\n', ' ')
    expect(splitReply(flattened)).toEqual({ reply: mine, words: '/eli5' })
    expect(splitReply(withReply({ ...mine, at: null }, 'Follow up'))).toEqual({ reply: { ...mine, at: null }, words: 'Follow up' })
    expect(splitReply('/eli5\n[Reply] To my message: > these words\nmore text')).toEqual({
        reply: null, words: '/eli5\n[Reply] To my message: > these words\nmore text'
    })
    replaceDraft('my-reply', 'Current draft')
    returnToDraft('my-reply', message)
    expect(splitReply(readDraft('my-reply'))).toEqual({ reply: mine, comment, words: 'Include tomorrow\nCurrent draft' })
})

test('T1895 a quote of my words jumps only to a unique matching personal message', () => {
    const text = 'Check the date picker'
    const mine: ReplyTo = { target: 'user', at: AT, quote: text }
    const turn: ConversationTurn = { role: 'user', ts: AT, parts: [{ kind: 'text', text }] }
    const from: ConversationTurn = { ...turn, via: { kind: 'api', from: 'Other session' } }
    const notice: ConversationTurn = { ...turn, via: { kind: 'api', client: 'notice' } }
    const answer: ConversationTurn = { ...turn, role: 'assistant' }
    const withQuote: ConversationTurn = {
        ...turn, parts: [{ kind: 'text', text: `[Reply] To your answer:\n> Prior answer\n\n${text}` }]
    }
    const turns = [from, notice, answer, withQuote]
    expect(replyTurnIndex(turns, mine, false)).toBe(3)
    expect(replyTurnIndex(turns, reply, true)).toBe(-1)
    expect(replyTurnIndex(turns, { ...mine, target: undefined }, true)).toBe(2)
    const rendered = { ...mine, quote: 'Review Attached file PDF' }
    expect(replyTurnIndex(turns, rendered, false)).toBe(3)
    expect(replyTurnIndex(turns, { ...rendered, at: null }, true)).toBe(-1)
    const sameSecond: ConversationTurn = {
        ...turn, ts: new Date(Date.parse(AT) + 400).toISOString(), parts: [{ kind: 'text', text: 'Check the receipt' }]
    }
    expect(replyTurnIndex([...turns, sameSecond], mine, true)).toBe(3)
    expect(replyTurnIndex([...turns, sameSecond], rendered, true)).toBe(-1)
    const stopped: ConversationTurn = { ...turn, parts: [{ kind: 'text', text: '[Request interrupted by user]' }] }
    expect(replyTurnIndex([...turns, stopped], rendered, true)).toBe(3)
    expect(replyTurnIndex(turns, { ...mine, at: '2026-12-24T03:06:00.000Z' }, true)).toBe(-1)
    expect(replyTurnIndex(turns, { ...mine, at: null }, false)).toBe(-1)
    expect(replyTurnIndex(turns, { ...mine, at: null }, true)).toBe(3)
    expect(replyTurnIndex([...turns, turn], mine, true)).toBe(-1)
})
