import { expect, test } from '@playwright/test'
import { createAgyTranscriptParser } from '../../src/main/transcript/agyTranscript'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { opencodeTurns } from '../../src/main/transcript/opencodeTranscript'
import type { ConversationTurn } from '../../src/shared/conversation'
import { finishedWorld, GIVEN_AT, stopFinishedWorlds } from './fixtures/finished-world'

const UNANSWERED = 'It has not answered since it was given this work.'
const BEFORE = `${UNANSWERED} Its answer before that: Menu fixed.`
const at = (second: number): string => new Date(GIVEN_AT + second * 1000).toISOString()
const lines = (rows: object[]): string => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'

const asks = (second: number, content: string) => ({ type: 'user', timestamp: at(second), message: { role: 'user', content } })
const says = (second: number, text: string) => ({ type: 'assistant', timestamp: at(second), message: { role: 'assistant', id: `m${second}`, content: [{ type: 'text', text }] } })
const queued = (second: number, prompt: string) => ({ type: 'attachment', timestamp: at(second), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt } })
const STOPPED = '[Request interrupted by user]'
const MENU = [asks(-100, 'Fix the menu'), says(-90, 'Menu fixed.')]
const claude = (...rows: object[]): ConversationTurn[] => parseClaudeTranscript(lines(rows))

const codexRow = (second: number, type: string, payload: object) => ({ timestamp: at(second), type, payload })
const codexTurn = (second: number, id: string, text: string, answer?: string) => [
    codexRow(second, 'event_msg', { type: 'task_started', turn_id: id }), codexRow(second, 'event_msg', { type: 'user_message', message: text }),
    ...(answer ? [
        codexRow(second + 20, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: answer }] }),
        codexRow(second + 20, 'event_msg', { type: 'task_complete', turn_id: id, last_agent_message: answer, duration_ms: 20_000 })
    ] : [])
]

/** agy dates a step when it starts, in whole seconds. */
function agy(...steps: [second: number, by: 'user' | 'agent', text: string][]): ConversationTurn[] {
    const parser = createAgyTranscriptParser()
    parser.write(lines(steps.map(([second, by, content], step_index) => (
        { step_index, type: by === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE', status: 'DONE', created_at: at(Math.floor(second)).replace('.000Z', 'Z'), content }
    ))))
    return parser.snapshot()
}

const opencode = (...messages: [second: number, role: 'user' | 'assistant', text: string, took?: number][]): ConversationTurn[] => opencodeTurns(messages.map(([second, role, text, took], n) => ({
    id: `msg_${n}`, parts: [{ type: 'text', text }],
    data: { role, time: { created: Date.parse(at(second)), ...(took ? { completed: Date.parse(at(second + took)) } : {}) }, ...(took ? { finish: 'stop' } : {}) }
})))

/** What the lead hears about the work it gave at second 0. */
async function told(turns: ConversationTurn[], set: Partial<ReturnType<typeof finishedWorld>> = {}, restart = false): Promise<string[]> {
    const w = Object.assign(finishedWorld(turns), set)
    if (restart) w.restart()
    expect(await w.look(60_000)).toBe(1)
    expect(await w.look(60_000)).toBe(0)
    return w.words()
}

test.afterEach(stopFinishedWorlds)

test.describe('T2229 the answer to earlier work is told as the answer to the work given now', () => {
    const unanswered: [string, ConversationTurn[]][] = [
        ['stopped by the person before it answered', claude(...MENU, asks(1, 'Fix the login'), asks(8, STOPPED))],
        ['cut off before it answered', claude(...MENU, asks(1, 'Fix the login'))],
        ['cut off before it was recorded', claude(...MENU)],
        ['only compacted since', claude(...MENU, { type: 'user', timestamp: at(5), isCompactSummary: true, message: { role: 'user', content: 'The menu was fixed.' } })],
        ['Codex', parseCodexTranscript(lines([...codexTurn(-100, 'one', 'Fix the menu', 'Menu fixed.'), ...codexTurn(1, 'two', 'Fix the login')]))],
        ['OpenCode', opencode([-100, 'user', 'Fix the menu'], [-98, 'assistant', 'Menu fixed.', 8], [1, 'user', 'Fix the login'])],
        ['Antigravity', agy([-100, 'user', 'Fix the menu'], [-95, 'agent', 'Menu fixed.'], [0.4, 'user', 'Fix the login'])]
    ]
    for (const [how, turns] of unanswered) {
        test(`${how}: the lead hears that the answer is the one before, once`, async () => {
            expect.soft(await told(turns)).toEqual([BEFORE])
            expect.soft(await told(turns, { state: 'exited' })).toEqual([`Its program ended. ${BEFORE}`])
            expect.soft(await told(turns, {}, true)).toEqual([`Idle since CLI Manager restarted. ${BEFORE}`])
        })
    }

    const answered: [string, ConversationTurn[]][] = [
        ['taken into the turn that ran', claude(asks(-100, 'Fix the menu'), says(-5, 'Looking at the menu.'), queued(3, 'And the login'), says(9, 'Login fixed.'))],
        ['waited in the queue', claude(asks(-100, 'Fix the menu'), says(4, 'Menu fixed.'), asks(5, 'Fix the login'), says(20, 'Login fixed.'))],
        ['the first work of a new conversation', claude(asks(6, 'Fix the login'), says(20, 'Login fixed.'))],
        ['stopped after its answer', claude(...MENU, asks(1, 'Fix the login'), says(20, 'Login fixed.'), asks(25, STOPPED))],
        ['compacted after its answer', claude(...MENU, asks(1, 'Fix the login'), says(20, 'Login fixed.'), { type: 'user', timestamp: at(30), isCompactSummary: true, message: { role: 'user', content: 'Both were fixed.' } })],
        ['dated before the work, behind a prompt dated after it', claude(...MENU, asks(1, 'Fix the login'), says(-3000, 'Login fixed.'))],
        ['dated before the work with its prompt, behind an answer dated later', claude(...MENU, asks(-3100, 'Fix the login'), says(-3000, 'Login fixed.'))],
        ['no times in the record', [{ role: 'user', ts: null, parts: [{ kind: 'text', text: 'Fix the login' }] }, { role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Login fixed.' }] }]],
        ['Codex, in a turn that began before', parseCodexTranscript(lines(codexTurn(-10, 'one', 'Fix the login', 'Login fixed.')))],
        ['OpenCode, in a step that began before', opencode([-10, 'user', 'Fix the login'], [-8, 'assistant', 'Login fixed.', 20])],
        ['Antigravity, in the same second', agy([-100, 'user', 'Fix the menu'], [-95, 'agent', 'Menu fixed.'], [-0.3, 'user', 'Fix the login'], [-0.2, 'agent', 'Login fixed.'])]
    ]
    for (const [how, turns] of answered) {
        test(`an answer that is there is still told: ${how}`, async () => {
            expect.soft(await told(turns)).toEqual(['Login fixed.'])
            expect.soft(await told(turns, { state: 'exited' })).toEqual(['Its program ended. Last answer: Login fixed.'])
        })
    }

    test('more work is given before the line about the first went: the first answer is still told, as the one before', async () => {
        const first = [...MENU, asks(1, 'Fix the login'), says(20, 'Login fixed.')]
        const line = `${UNANSWERED} Its answer before that: Login fixed.`

        const soon = finishedWorld(claude(...first))
        soon.now = soon.changedAt = GIVEN_AT + 20_000
        expect(await soon.look(3000)).toBe(0)
        soon.teller.noteInput('worker', 'lead', soon.now)
        soon.change(claude(...first, asks(24, 'Fix the footer')))
        soon.state = 'exited'
        expect(await soon.look(5000)).toBe(1)
        expect.soft(soon.words()).toEqual([`Its program ended. ${line}`])

        const late = Object.assign(finishedWorld(claude(...first)), { leadBusy: true })
        late.now = late.changedAt = GIVEN_AT + 20_000
        expect(await late.look(60_000)).toBe(0)
        late.teller.noteInput('worker', 'lead', late.now)
        late.change(claude(...first, asks(81, 'Fix the footer'), asks(85, STOPPED)))
        late.leadBusy = false
        expect(await late.look(5000)).toBe(1)
        expect.soft(late.words()).toEqual([line])
        for (const w of [soon, late]) expect(w.teller.list()).toEqual([])
    })

    test('once the later work is answered, that answer is told alone', async () => {
        const w = finishedWorld(claude(...MENU, asks(1, 'Fix the login'), says(20, 'Login fixed.'), asks(31, 'Fix the footer'), says(35, 'Footer fixed.')))
        w.teller.noteInput('worker', 'lead', GIVEN_AT + 30_000)
        await w.look(60_000)
        expect(w.words()).toEqual(['Footer fixed.'])
    })

    test('the earlier answer is cut and masked like any other, and said to be missing when it has no words', async () => {
        const answer = (text: string) => claude(asks(-100, 'Fix the menu'), says(-90, text), asks(1, 'Fix the login'))
        const [long] = await told(answer('m'.repeat(900)))
        expect.soft(long).toBe(`${UNANSWERED} Its answer before that: ${'m'.repeat(199)}…`)
        const key = ['sk', 'ant', 'api03', 'Zx9'.repeat(12)].join('-')
        const [secret] = await told(answer(`The key is ${key} now`))
        expect.soft(secret).toContain('Its answer before that: The key is')
        expect.soft(secret).not.toContain(key)
        expect.soft(await told(answer('```\nnpm test\n```'))).toEqual([UNANSWERED])
    })

    test('a turn that failed before the work is not called the failure of this work, and subagents have said nothing so far', async () => {
        const failed: ConversationTurn[] = [{ role: 'assistant', ts: at(-90), parts: [{ kind: 'text', text: 'API Error: 500', error: true }] }, { role: 'user', ts: at(1), parts: [{ kind: 'text', text: 'Fix the login' }] }]
        expect.soft(await told(failed)).toEqual([`${UNANSWERED} Its answer before that: API Error: 500`])
        expect.soft(await told(claude(...MENU, asks(1, 'Fix the login')), { agentsRun: true })).toEqual([`Its subagents may still run: wait or read it again for the final answer. ${BEFORE}`])
    })
})
