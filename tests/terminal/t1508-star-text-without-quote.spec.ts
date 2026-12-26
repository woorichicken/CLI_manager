import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationTurn } from '../../src/shared/conversation'
import { withReply, withSkillQuotes } from '../../src/shared/replyTo'
import { StarStore } from '../../src/main/StarStore'
import { StarredMessages } from '../../src/main/StarredMessages'

/**
 * T1508 — a starred message of the person's that replies to an answer: the starred list and the closed conversation's window copy
 * the person's words, as Chat's own Copy does — not the quote's head the agent reads. The file keeps the message whole.
 */

const AT = '2026-12-25T01:00:00.000Z'
const REPLY = { at: '2026-12-25T00:59:00.000Z', quote: '취소 규칙은 세 줄이면 충분합니다.\n절반만 돌려줍니다.' }
const WORDS = '두 번째 줄은 빼줘\n\n나머지는 그대로'

let dir = ''
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1508-')) })
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function starred(role: 'user' | 'assistant', text: string): { text: string | null; preview: string; file: string } {
    const said: ConversationTurn = { role, ts: AT, parts: [{ kind: 'text', text }] }
    const stars = new StarredMessages({
        store: new StarStore(path.join(dir, 'starred-messages.json')),
        conversation: () => ({ agent: 'claude', read: { turns: [said], totalTurns: 1, truncated: false } }),
        turns: () => null,
        session: () => ({ name: 'Booking', workspaceName: 'shop', cwd: dir }),
        openSession: () => undefined,
        hasRecord: () => true,
        folderExists: () => true,
        resume: async () => 'new-session',
        changed: () => {}
    })
    expect(stars.star('a', { conversationId: 'c-1', turnIndex: 0, turnTs: AT, role, words: { hash: 0, length: 0 } })).toEqual({ ok: true })
    const [star] = stars.list()
    return { text: stars.text(star.id), preview: star.preview, file: fs.readFileSync(path.join(dir, 'starred-messages.json'), 'utf8') }
}

test('T1508 the person\'s words come back without the quote; the file keeps both', () => {
    const star = starred('user', withReply(REPLY, WORDS))
    expect(star.text).toBe(WORDS)
    expect(star.file).toContain('취소 규칙은 세 줄이면 충분합니다.')
})

test('T1508 a skill with its quote under it comes back as the skill and its words', () => {
    expect(starred('user', withSkillQuotes({ reply: REPLY }, '/eli5 쉽게')!).text?.trim()).toBe('/eli5 쉽게')
})

test('T1508 a message without a quote, and an answer that opens like one, come back as they are', () => {
    expect(starred('user', WORDS).text).toBe(WORDS)
    fs.rmSync(path.join(dir, 'starred-messages.json'))
    const answer = withReply(REPLY, 'this is what the app puts before a reply')
    expect(starred('assistant', answer).text).toBe(answer)
})
