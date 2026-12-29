import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { readPrompt } from '../../src/main/promptScreen'
import { rowAnswerChoices } from '../../src/renderer/src/phone/rowAnswer'

/**
 * T534 — an answer from the phone's list row goes to the terminal once (PR #388 review 2, fb-1217-chat W4).
 *
 * The row lets its choices go live again 1 s after an answer when the same question is still read (a question asked
 * again). That wait is not what stops a second answer: main does — ConversationService.answerPromptInLane refuses an
 * answer whose signature is not the one on screen, and one already answered while the agent drew nothing since
 * (`lastAnswer`: the question, until the screen is seen without it). These lock that with a terminal that never redraws.
 *
 *  1. The same choice tapped twice, the screen unchanged: answered, then `prompt_changed`; the keys went once.
 *  2. The question changed on the Mac right before the tap (the row still had the old signature): `prompt_changed`,
 *     no key at all.
 *  3. The agent printed again while the question stayed: still the answered one, no key. A question asked again
 *     answers (it went away in between) — T540.
 */

const QUESTION = fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.322-askuserquestion.txt'), 'utf8').replace(/\s+$/, '').split('\n')

function frozenTerminal() {
    let screen = QUESTION
    let outputAt = 1
    const writes: string[] = []
    return {
        writes,
        screen: () => screen,
        lastOutputAt: () => outputAt,
        writeInput: (_id: string, data: string) => void writes.push(data),
        show: (next: string[]) => {
            screen = next
            outputAt += 1
        },
        redraw: () => void (outputAt += 1)
    }
}

function serviceOn(terminal: ReturnType<typeof frozenTerminal>, flush: () => Promise<void> = async () => undefined): ConversationService {
    const deps: ConversationServiceDeps = {
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => terminal.screen(),
            flush,
            lastOutputAt: () => terminal.lastOutputAt(),
            hasExited: () => false,
            showsAwaitingInput: () => false,
            inputBox: () => ({ typed: '' }),
            codexInput: () => ({ typed: '' })
        },
        hasTerminal: () => true,
        writeInput: (id, data) => terminal.writeInput(id, data),
        type: async () => true,
        onChange: () => undefined
    }
    return new ConversationService(deps)
}

test.describe('T534 a list-row answer reaches the terminal once', () => {
    test('the fixture is a question the row offers', () => {
        const menu = readPrompt(QUESTION, 'claude')!
        expect(menu.kind).toBe('question')
        expect(rowAnswerChoices(menu).length).toBeGreaterThan(0)
    })

    test('the same choice twice on an unchanged screen: answered, then prompt_changed — the keys went once', async () => {
        const terminal = frozenTerminal()
        const conversations = serviceOn(terminal)
        const menu = readPrompt(terminal.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await conversations.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const firstKeys = [...terminal.writes]
        expect(firstKeys).toContain('\r')
        const second = await conversations.answerPrompt('s', answer)
        expect(second).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(terminal.writes).toEqual(firstKeys)
    })

    test('one held up on its way and another option pressed meanwhile: the first goes, the second is refused', async () => {
        const terminal = frozenTerminal()
        let letThrough = (): void => undefined
        const held = new Promise<void>((resolve) => { letThrough = resolve })
        const conversations = serviceOn(terminal, () => held)
        const { signature } = readPrompt(terminal.screen(), 'claude')!
        const both = Promise.all([0, 1].map((optionIndex) => conversations.answerPrompt('s', { signature, optionIndex })))
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(terminal.writes).toEqual([])
        letThrough()
        expect(await both).toMatchObject([{ status: 'answered' }, { status: 'rejected', reason: 'prompt_changed' }])
        expect(terminal.writes.filter((key) => key === '\r')).toHaveLength(1)
    })

    test('the question changed right before the tap: prompt_changed, no key', async () => {
        const terminal = frozenTerminal()
        const conversations = serviceOn(terminal)
        const old = readPrompt(terminal.screen(), 'claude')!
        terminal.show(QUESTION.map((line) => (line.trimEnd() === 'Pick a color' ? 'Pick a size' : line)))
        expect(readPrompt(terminal.screen(), 'claude')!.signature).not.toBe(old.signature)
        const result = await conversations.answerPrompt('s', { signature: old.signature, optionIndex: 0 })
        expect(result).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(terminal.writes).toEqual([])
    })

    test('the agent printed again but the question stayed: still the answered one — no key (T540 a)', async () => {
        const terminal = frozenTerminal()
        const conversations = serviceOn(terminal)
        const menu = readPrompt(terminal.screen(), 'claude')!
        const answer = { signature: menu.signature, optionIndex: 0 }
        expect(await conversations.answerPrompt('s', answer)).toEqual({ status: 'answered' })
        const once = terminal.writes.length
        terminal.redraw()
        expect(await conversations.answerPrompt('s', answer)).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(terminal.writes.length).toBe(once)
    })
})
