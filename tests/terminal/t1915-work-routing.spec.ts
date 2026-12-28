import { test, expect } from '@playwright/test'
import { keepsTurn, workTurns } from '../../src/renderer/src/utils/work'
import { applyYourTurn, checkYourTurn, parseYourTurn } from '../../src/renderer/src/utils/yourTurn'

const day = 86400000
const at = day * 5
const automatic = { unknown: false, asks: false }

test('T1915 the end of the turn starts the clock even if the human wrote almost a day earlier', () => {
    const reply = { ...automatic, lastHumanAt: at - day + 1 }
    expect(keepsTurn(reply, false, at, at + day - 1)).toBe(true)
    expect(keepsTurn(reply, false, at, at + day)).toBe(false)
    expect(keepsTurn({ ...reply, lastHumanAt: at - day }, true, at, at)).toBe(false)
    expect(keepsTurn(undefined, false, at, at)).toBe(true)
    expect(keepsTurn({ ...automatic, unknown: true }, false, at, at)).toBe(true)
    expect(keepsTurn({ ...automatic, asks: true }, true, at, at)).toBe(true)
    expect(keepsTurn({ ...automatic, asks: true }, false, at, at)).toBe(false)
})

test('T1916 an automatic follow-up cannot extend, erase or reopen a previous turn', () => {
    const follow = { ...automatic, previousAskAt: at }
    expect(keepsTurn(follow, true, at + 1, at + 10)).toBe(true)
    expect(keepsTurn(follow, false, at + 1, at + 10)).toBe(false)
    expect(keepsTurn(follow, true, at + 1, at + day)).toBe(false)
    expect(keepsTurn({ ...automatic, previousHumanTurnAt: at }, false, at + 1, at + 10)).toBe(true)
    const marks = applyYourTurn(checkYourTurn({ a: { at } }, 'a', at), [{ sessionId: 'a', state: 'done', unseenSince: at + 1 }])
    const saved = parseYourTurn(JSON.stringify(marks))
    expect(saved.a.checkedThrough).toBe(at)
    expect(keepsTurn(follow, true, at + 1, at + 10, saved.a.checkedThrough)).toBe(false)
    expect(checkYourTurn(marks, 'a', at)).toBe(marks)
})

test('T1916 a checked question stays checked across an error, waiting and a seen completion', () => {
    for (const state of ['error', 'waiting', 'idle'] as const) {
        const checked = checkYourTurn({ a: { at } }, 'a', at)
        const next = applyYourTurn(checked, [
            { sessionId: 'a', state: 'working' }, { sessionId: 'a', state },
            { sessionId: 'a', state: 'done', unseenSince: at + 1000 }
        ])
        expect(next.a.checkedThrough).toBe(at)
    }
    expect(keepsTurn(undefined, false, at, at + day)).toBe(false)
    expect(keepsTurn({ unknown: true, asks: false }, false, at, at + day)).toBe(false)
})

test('T1916 a watched automatic turn cannot dismiss an unanswered request', () => {
    const after = applyYourTurn({ a: { at } }, [
        { sessionId: 'a', state: 'working' }, { sessionId: 'a', state: 'idle' }
    ])
    expect(after.a?.seenFollowUp).toBe(true)
    expect(keepsTurn({ ...automatic, previousAskAt: at }, true, at, at + 1, 0, true)).toBe(true)
    expect(keepsTurn({ ...automatic, lastHumanAt: at + 1, asks: true }, true, at, at + 2, 0, true)).toBe(false)
})

test('T1916 a seen follow-up drops out of classification after one day', () => {
    const marks = { a: { at, seenFollowUp: true }, b: { at } } as const
    const ids = (now: number) => workTurns({
        ids: ['a', 'b'], requests: [], marks, now, stateOf: () => 'idle', isBot: () => false, since: () => at
    }).map(turn => turn.id)
    expect(ids(at + day - 1)).toEqual(['a', 'b'])
    expect(ids(at + day)).toEqual(['b'])
})
