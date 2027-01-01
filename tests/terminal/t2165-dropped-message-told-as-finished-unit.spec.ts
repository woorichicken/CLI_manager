import { expect, test } from '@playwright/test'
import { inputHash, markApiTurns } from '../../src/main/ApiInputLog'
import { FinishedSessions, finishedAnswer } from '../../src/main/FinishedSessions'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'

type Entry = Record<string, unknown>
const at = (second: number): string => new Date(Date.UTC(2027, 0, 1, 10, 0, second)).toISOString()
const ms = (second: number): number => Date.parse(at(second))
const says = (second: number, content: string): Entry => ({ type: 'system', subtype: 'informational', content, level: 'warning', timestamp: at(second) })
const dropped = (second: number, name = '/todos'): Entry[] => [says(second, `Unknown command: ${name}`), says(second, 'Args from unknown skill: fix is done')]
const user = (second: number, content: string): Entry => ({ type: 'user', timestamp: at(second), message: { role: 'user', content } })
const answer = (second: number, text: string): Entry => ({ type: 'assistant', timestamp: at(second), message: { role: 'assistant', id: `m${second}`, stop_reason: 'end_turn', content: text ? [{ type: 'text', text }] : [] } })
const NOTICE = '[Notice] Use the work account'
const DROPPED = 'Its last turn failed: Unknown command /todos, so the whole message was dropped.'
const EARLIER = [user(1, 'Fix the login'), answer(5, 'Login fixed.')]

/** What the lead is told, line by line, about a message it sent at second 10; `then` is recorded before a second look. */
async function told(entries: Entry[], { restart = false, clock = 0, then = [] as Entry[] } = {}): Promise<string[]> {
    let now = ms(10)
    let record = entries
    const lines: string[] = []
    const saved = new Map<string, unknown>()
    const start = (): FinishedSessions => new FinishedSessions({
        store: { get: (key) => saved.get(key), set: (key, value) => void saved.set(key, value) },
        enabled: () => true, related: (parent) => parent === 'lead', settle: async () => undefined, now: () => now, tickMs: 3_600_000, restoreGraceMs: 1,
        session: (name) => ({ name, agent: true, local: true }), activity: () => ({ state: 'resting', changedAt: ms(10) }),
        lastWords: async (_, since) => {
            const turns = parseClaudeTranscript(record.map((entry) => JSON.stringify(entry)).join('\n'))
            const found = finishedAnswer(markApiTurns(turns, [{ h: inputHash(NOTICE), at: ms(14), client: 'notice' }], undefined, 'claude'), since)
            return { text: found?.text ?? '', error: found?.error }
        },
        attempt: async (_to, line) => (lines.push(line), { status: 'sent' }), onTyped: () => undefined
    })
    let teller = start()
    teller.noteInput('worker', 'lead', now)
    now = ms(30) + clock
    if (restart) {
        teller.stop()
        teller = start()
        now += 60_000
    }
    await teller.tick()
    record = [...entries, ...then]
    now += 60_000
    await teller.tick()
    teller.stop()
    return lines.map((line) => line.replace(/^\[Session finished · worker · climanager:\/\/session\/worker\] ?/, '').replace(/ ?\(Sent by CLI Manager.*/, ''))
}

test.describe('T2165 a message the agent dropped is told as finished', () => {
    test('the lead hears that it was dropped, not an earlier answer', async () => {
        expect.soft(await told(dropped(11))).toEqual([DROPPED])
        expect.soft(await told([...EARLIER, ...dropped(11)])).toEqual([DROPPED])
        expect.soft(await told([...EARLIER, ...dropped(11)], { restart: true }), 'after a restart').toEqual([DROPPED])
        expect.soft(await told([...EARLIER, ...dropped(11)], { clock: 3_600_000 }), 'the clock went ahead').toEqual([DROPPED])
        expect.soft(await told([says(11, 'Unknown command: /todo. Did you mean /todos?')]))
            .toEqual(['Its last turn failed: Unknown command /todo, so the whole message was dropped.'])
        expect.soft(await told([says(11, 'Unknown command: /todo.list. Did you mean /todos?')]), 'a name with a dot')
            .toEqual(['Its last turn failed: Unknown command /todo.list, so the whole message was dropped.'])
    })

    test('work given again, or a name mistyped before or after it, keeps the answer', async () => {
        expect(await told([...dropped(11), user(14, 'Fix the todos'), answer(20, 'Todos fixed.')])).toEqual(['Todos fixed.'])
        expect(await told([user(11, 'Fix the logout'), answer(20, 'Logout fixed.'), ...dropped(25, '/exot')])).toEqual(['Logout fixed.'])
        expect(await told([...dropped(4), user(11, 'Fix the todos'), answer(20, 'Todos fixed.')])).toEqual(['Todos fixed.'])
    })

    test('the clock went back, or a prompt was stopped: told once, as before', async () => {
        expect(await told([...EARLIER, ...dropped(8)])).toEqual(['Login fixed.'])
        expect(await told([...EARLIER, user(11, 'Go on'), user(12, '[Request interrupted by user]'), ...dropped(13, '/exot')])).toEqual(['Login fixed.'])
    })

    test('it is told once, whatever is recorded next', async () => {
        expect(await told(dropped(11), { then: [user(50, 'Fix the todos'), answer(55, 'Todos fixed.')] })).toHaveLength(1)
        expect(await told([says(11, 'Set model to opus')])).toEqual([''])
        expect(await told([user(11, 'What does it say?'), answer(20, 'Unknown command: /todos')])).toEqual(['Unknown command: /todos'])
    })
})
