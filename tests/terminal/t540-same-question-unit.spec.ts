import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { readPrompt } from '../../src/main/promptScreen'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { screenShowsBusy, screenShowsCodexPrompt, screenShowsInputBox } from '../../src/main/screenLines'

/**
 * T540 — PR #388 review m4 (fb-1217-chat W4): after an answer, is the same question on screen the one just answered
 * or a new one? The real 2.1.322 screen of AskUserQuestion with a background agent running: the agent's rows above the
 * dialog print while the question waits — output, but not a new question.
 *
 *  a. Only the rows above the dialog changed (the agent's line, a spinner): a second tap of the same choice sends no
 *     key — it was the answered question, still waiting for the agent to read the keys.
 *  b. The question went away (the agent took the answer, worked) and the same words were asked again: answered.
 *  c. The question never went away and no key was taken for ANSWER_HOLD (the keys were lost): answerable again.
 *  d. Gone for 0, 100 or 300 ms and asked again (T531's re-ask on f40d6dae): answered — the mirror tells each parsed
 *     chunk, so no gap is too short. 282103ed looked every 250 ms and refused it for 30 s.
 *  e. A dialog half redrawn (no question, no input box, no spinner) between two of its frames: still the answered one.
 *  f. The same on a real TerminalMirror: question, answer, the chat-mock's answer and box, the question again — three
 *     chunks, no await between them. 282103ed answered the second tap only after a 250 ms look.
 *  g. What reads as «past the question»: Claude's box, a spinner, Codex 0.166's `›` row — not a dialog, not Codex's
 *     highlighted option or its notes row.
 *
 * a–c run twice: on a mirror that tells each parsed chunk (the app's) and on one that does not (the 250 ms look).
 */

const QUESTION = fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.322-askuserquestion.txt'), 'utf8').replace(/\s+$/, '').split('\n')
const AGENT_ROW = QUESTION.findIndex((line) => line.includes('Backgrounded agent'))
const WORKING = ['⏺ Got it.', '', '✻ Thinking… (3s · esc to interrupt)', '', '─'.repeat(40), '❯ ', '─'.repeat(40)]
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const HALF_DRAWN = QUESTION.slice(0, AGENT_ROW + 1)

function terminal(parsed = true) {
    let screen = QUESTION
    let outputAt = 1
    const writes: string[] = []
    const listeners = new Set<(id: string) => void>()
    return {
        writes,
        parsed,
        screen: () => screen,
        lastOutputAt: () => outputAt,
        onParsed: (listener: (id: string) => void) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        show: (next: string[]) => {
            screen = next
            outputAt += 1
            for (const listener of listeners) listener('s')
        }
    }
}

function serviceOn(t: ReturnType<typeof terminal>, answerHoldMs?: number): ConversationService {
    const deps: ConversationServiceDeps = {
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => t.screen(),
            flush: async () => undefined,
            lastOutputAt: () => t.lastOutputAt(),
            hasExited: () => false,
            showsAwaitingInput: () => false,
            inputBox: () => ({ typed: '' }),
            codexInput: () => ({ typed: '' }),
            ...(t.parsed ? { onParsed: t.onParsed } : {})
        },
        hasTerminal: () => true,
        writeInput: (_id, data) => void t.writes.push(data),
        type: async () => true,
        onChange: () => undefined,
        ...(answerHoldMs !== undefined ? { answerHoldMs } : {})
    }
    return new ConversationService(deps)
}

for (const parsed of [true, false]) test.describe(`T540 the same question after an answer (${parsed ? 'each parsed chunk' : 'a look every 250 ms'})`, () => {
    test('a. only the rows above the dialog printed: the second tap sends no key', async () => {
        const t = terminal(parsed)
        const service = serviceOn(t)
        const menu = readPrompt(t.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const keys = t.writes.length
        expect(keys).toBeGreaterThan(0)
        for (const row of ['  ⎿  Backgrounded agent (3s · ↓ to manage)', '  ⎿  Backgrounded agent (4s · ↓ to manage)']) {
            t.show(QUESTION.map((line, index) => (index === AGENT_ROW ? row : line)))
            expect(readPrompt(t.screen(), 'claude')!.signature, 'the same question, the same signature').toBe(menu.signature)
            await sleep(400)
            const again = await service.answerPrompt('s', answer)
            console.log(`T540 a: second tap → ${JSON.stringify(again)} · keys ${t.writes.length} (first answer ${keys})`)
            expect(again).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        }
        expect(t.writes.length, 'the keys went once').toBe(keys)
    })

    test('b. the question went away and the same words were asked again: answered', async () => {
        const t = terminal(parsed)
        const service = serviceOn(t)
        const menu = readPrompt(t.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const keys = t.writes.length
        t.show(WORKING)
        await sleep(400)
        t.show(QUESTION)
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        expect(t.writes.length).toBe(keys * 2)
    })

    test('c. the question stayed and no key was taken for the hold: answerable again', async () => {
        const t = terminal(parsed)
        const service = serviceOn(t, 600)
        const menu = readPrompt(t.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const keys = t.writes.length
        expect(await service.answerPrompt('s', answer)).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        await sleep(800)
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        expect(t.writes.length).toBe(keys * 2)
    })
})

test.describe('T540 a question asked again soon after its answer', () => {
    for (const gap of [0, 100, 300]) {
        test(`d. gone for ${gap} ms, then the same words: answered`, async () => {
            const t = terminal()
            const service = serviceOn(t)
            const menu = readPrompt(t.screen(), 'claude')!
            const answer = { signature: menu.signature, optionIndex: 0 }
            expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
            const keys = t.writes.length
            t.show(WORKING)
            if (gap > 0) await sleep(gap)
            t.show(QUESTION)
            expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
            expect(t.writes.length).toBe(keys * 2)
        })
    }

    test('e. the dialog half redrawn between two frames: still the answered one, no key', async () => {
        const t = terminal()
        const service = serviceOn(t)
        const menu = readPrompt(t.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const keys = t.writes.length
        expect(readPrompt(HALF_DRAWN, 'claude'), 'no question on the half-drawn screen').toBeNull()
        t.show(HALF_DRAWN)
        t.show(QUESTION)
        expect(await service.answerPrompt('s', answer)).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(t.writes.length).toBe(keys)
    })
})

const FIXTURES = path.join(__dirname, 'fixtures', 'prompts')
const fixture = (name: string): string[] => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\s+$/, '').split('\n')
const CLEAR = '\x1b[2J\x1b[H'
const COLS = 120
const ANSWERED_BOX = ['CHOSE: Red', '', '─'.repeat(COLS - 2), '❯ ', '─'.repeat(COLS - 2)]

test('f. a real mirror: the question, its answer, the question again in three chunks — answered twice', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 40 }), hasTerminal: () => true } as never)
    events.emit('created', 's', COLS, 40)
    const print = (rows: string[]) => events.emit('output', 's', CLEAR + rows.join('\r\n'))
    const writes: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: (_id, data) => void writes.push(data),
        type: async () => true,
        onChange: () => undefined
    })
    print(QUESTION)
    await mirror.flush('s')
    const menu = readPrompt(mirror.screen('s'), 'claude')!
    expect(menu, 'the mirror reads the question').not.toBeNull()
    const answer = { signature: menu.signature, optionIndex: 0 }
    expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
    const keys = writes.length
    print(ANSWERED_BOX)
    print(QUESTION)
    await mirror.flush('s')
    expect(await service.answerPrompt('s', answer)).toEqual({ status: 'answered' })
    expect(writes.length).toBe(keys * 2)
    print(QUESTION.map((line, index) => (index === AGENT_ROW ? '  ⎿  Backgrounded agent (9s · ↓ to manage)' : line)))
    await mirror.flush('s')
    expect(await service.answerPrompt('s', answer), 'a footer redraw is still the answered one').toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
    expect(writes.length).toBe(keys * 2)
})

test('g. the screens that read as past the question, and the ones that do not', () => {
    const past = (rows: string[]) => screenShowsBusy(rows) || screenShowsInputBox(rows) || screenShowsCodexPrompt(rows)
    expect(past(ANSWERED_BOX), 'Claude box').toBe(true)
    expect(past(WORKING), 'spinner').toBe(true)
    expect(past(fixture('codex-0.166-question-answered.txt')), 'Codex › row').toBe(true)
    expect(past(QUESTION), 'Claude dialog').toBe(false)
    expect(past(HALF_DRAWN), 'half-drawn dialog').toBe(false)
    for (const name of ['codex-0.166-exec-approval.txt', 'codex-0.166-patch-approval.txt', 'codex-0.166-question-q1.txt', 'codex-0.166-question-q2-notes.txt']) {
        expect(past(fixture(name)), name).toBe(false)
    }
})
