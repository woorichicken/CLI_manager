import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { readPrompt } from '../../src/main/promptScreen'

/**
 * T540 — PR #388 review m4 (fb-1217-chat W4): after an answer, is the same question on screen the one just answered
 * or a new one? The real 2.1.322 screen of AskUserQuestion with a background agent running: the agent's rows above the
 * dialog print while the question waits — output, but not a new question.
 *
 *  a. Only the rows above the dialog changed (the agent's line, a spinner): a second tap of the same choice sends no
 *     key — it was the answered question, still waiting for the agent to read the keys.
 *  b. The question went away (the agent took the answer, worked) and the same words were asked again: answered.
 *  c. The question never went away and no key was taken for ANSWER_HOLD (the keys were lost): answerable again.
 */

const QUESTION = fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.322-askuserquestion.txt'), 'utf8').replace(/\s+$/, '').split('\n')
const AGENT_ROW = QUESTION.findIndex((line) => line.includes('Backgrounded agent'))
const WORKING = ['⏺ Got it.', '', '✻ Thinking… (3s · esc to interrupt)', '', '─'.repeat(40), '❯ ', '─'.repeat(40)]
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function terminal() {
    let screen = QUESTION
    let outputAt = 1
    const writes: string[] = []
    return {
        writes,
        screen: () => screen,
        lastOutputAt: () => outputAt,
        show: (next: string[]) => {
            screen = next
            outputAt += 1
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
            codexInput: () => ({ typed: '' })
        },
        hasTerminal: () => true,
        writeInput: (_id, data) => void t.writes.push(data),
        type: async () => true,
        onChange: () => undefined,
        ...(answerHoldMs !== undefined ? { answerHoldMs } : {})
    }
    return new ConversationService(deps)
}

test.describe('T540 the same question after an answer', () => {
    test('a. only the rows above the dialog printed: the second tap sends no key', async () => {
        const t = terminal()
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
        const t = terminal()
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
        const t = terminal()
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
