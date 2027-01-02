import { expect, test } from '@playwright/test'
import type { ConversationTurn } from '../../src/shared/conversation'
import { finishedWorld, GIVEN_AT, stopFinishedWorlds } from './fixtures/finished-world'

const LOST = 'Its terminal was cut off. Its program did not end by itself.'
const said = (role: 'user' | 'assistant', second: number, text: string): ConversationTurn => ({ role, ts: new Date(GIVEN_AT + second * 1000).toISOString(), parts: [{ kind: 'text', text }] })
const EARLIER = [said('user', -100, 'Fix the menu'), said('assistant', -90, 'Menu fixed.'), said('user', 1, 'Fix the login')]
const ANSWERED = [...EARLIER, said('assistant', 3, 'Login fixed.')]
const CUT_OFF = { state: 'exited', lost: true } as const

test.afterEach(stopFinishedWorlds)

test.describe('T2232 work whose terminal host went away is told as a program that ended', () => {
    test('the lead hears that the host stopped, and whether its answer is from before the work', async () => {
        for (const [turns, words] of [
            [EARLIER, `${LOST} No answer to this work is in its conversation. Its answer before that: Menu fixed.`], [ANSWERED, `${LOST} Last answer: Login fixed.`], [[], LOST]
        ] as [ConversationTurn[], string][]) {
            const w = Object.assign(finishedWorld(turns), CUT_OFF)
            expect(await w.look(5000)).toBe(1)
            expect(await w.look(3_600_000)).toBe(0)
            expect.soft(w.words()).toEqual([words])
        }
    })

    test('a program that ended by itself still says that', async () => {
        const w = Object.assign(finishedWorld(ANSWERED), { state: 'exited' })
        expect(await w.look(5000)).toBe(1)
        expect(w.words()).toEqual(['Its program ended. Last answer: Login fixed.'])
    })
})
