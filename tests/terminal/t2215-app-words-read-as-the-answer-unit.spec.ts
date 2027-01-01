import { expect, test } from '@playwright/test'
import type { FinishedActivity } from '../../src/main/FinishedSessions'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import type { ConversationTurn } from '../../src/shared/conversation'
import { finishedWorld, GIVEN_AT, stopFinishedWorlds } from './fixtures/finished-world'

const GONE = 'No agent is left in its terminal, only its shell.'
const CHANGED = 'Its conversation was changed after the work was given, and the one open now has no answer to it.'
const at = (second: number): string => new Date(GIVEN_AT + second * 1000).toISOString()
const dropped = (name: string): ConversationTurn[] => parseClaudeTranscript(JSON.stringify({ type: 'system', subtype: 'informational', content: `Unknown command: ${name}`, level: 'warning', timestamp: at(1) }))
const says = (text: string): ConversationTurn[] => [{ role: 'user', ts: at(1), parts: [{ kind: 'text', text: 'Go on' }] }, { role: 'assistant', ts: at(3), parts: [{ kind: 'text', text }] }]

test.afterEach(stopFinishedWorlds)

test.describe('T2215 what the app says about the work reads as the agent\'s own answer', () => {
    const ends: [string, { gone?: boolean; state?: FinishedActivity }, string][] = [
        ['the agent ended', { gone: true }, GONE], ['the program ended', { state: 'exited' }, 'Its program ended.']
    ]
    for (const [how, set, lead] of ends) {
        test(`${how}: only the agent's words are called its last answer`, async () => {
            const cases: [ConversationTurn[], string, string][] = [
                [dropped('/todos'), 'one', `${lead} Unknown command /todos, so the whole message was dropped.`],
                [[], 'two', `${lead} ${CHANGED}`],
                [says('Login fixed.'), 'one', `${lead} Last answer: Login fixed.`],
                [[], 'one', lead]
            ]
            for (const [turns, conversation, words] of cases) {
                const w = Object.assign(finishedWorld(turns), set, { conversation })
                expect(await w.look(60_000)).toBe(1)
                expect(await w.look(60_000)).toBe(0)
                expect.soft(w.words()).toEqual([words])
            }
        })
    }

    test('after a restart, and with a command still running', async () => {
        const again = finishedWorld(dropped('/todos'))
        again.restart()
        expect(await again.look(61_000)).toBe(1)
        expect.soft(again.words()).toEqual(['Its last turn failed: Unknown command /todos, so the whole message was dropped.'])
        const runs = Object.assign(finishedWorld([], 'agy'), { conversation: 'two', screen: ['  ● [15:53:48] sleep 70   running', '─'.repeat(40)] })
        expect(await runs.look(5000)).toBe(1)
        expect.soft(runs.words()).toEqual([`A command it started still runs in the background. ${CHANGED}`])
    })

    test('a turn that failed is called failed after the agent or the program ended', async () => {
        const failed = (): ConversationTurn[] => [{ role: 'assistant', ts: at(3), parts: [{ kind: 'text', text: 'API Error: 500', error: true }] }]
        for (const [, set, lead] of ends) {
            const w = Object.assign(finishedWorld(failed()), set)
            expect(await w.look(60_000)).toBe(1)
            expect.soft(w.words()).toEqual([`${lead} Its last turn failed: API Error: 500`])
        }
    })

    test('the name of a dropped command is whole, and an answer still loses its marks', async () => {
        const w = finishedWorld(dropped('/mcp__github__review_pr'))
        expect(await w.look(5000)).toBe(1)
        expect.soft(w.words()).toEqual(['Its last turn failed: Unknown command /mcp__github__review_pr, so the whole message was dropped.'])
        const marked = finishedWorld(says('## **Login** `fixed`'))
        await marked.look(5000)
        expect(marked.words()).toEqual(['Login fixed'])
    })

    test('the agent ends, or the conversation changes, while the lead is busy: one line, with the words of that moment', async () => {
        const w = finishedWorld(says('Login fixed.'))
        w.leadBusy = true
        expect(await w.look(5000)).toBe(0)
        Object.assign(w, { conversation: 'two', gone: true })
        w.change([])
        expect(await w.look(-3_600_000)).toBe(0)
        w.leadBusy = false
        expect(await w.look(3_660_000)).toBe(1)
        expect(await w.look(3_600_000)).toBe(0)
        expect.soft(w.words()).toEqual([`${GONE} ${CHANGED}`])
    })
})
