import { expect, test } from '@playwright/test'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'

function tracked(...chunks: string[]) {
    const tracker = new CLISessionTracker()
    let typed = 0
    for (const chunk of chunks) tracker.processInput('work', chunk, () => undefined, () => { typed++ })
    return { typed, received: tracker.hasReceivedInput('work'), ...tracker.getPendingInput('work') }
}

const untouched = { typed: 0, received: false, text: '', uncertain: false }
const move = '\x1b[<35;110;9M'

test('T1943 pointer motion with no button, including modifiers, leaves work untouched', () => {
    for (const code of [35, 39, 43, 47, 51, 55, 59, 63]) {
        expect(tracked(`\x1b[<${code};110;9M`), String(code)).toEqual(untouched)
    }
    expect(tracked(move + move)).toEqual(untouched)
})

test('T1943 only a completed motion report clears the uncertainty of a split sequence', () => {
    for (let at = 1; at < move.length; at++) {
        const prefix = move.slice(0, at)
        expect(tracked(prefix).uncertain).toBe(true)
        expect(tracked(prefix, move.slice(at))).toEqual(untouched)
    }
    expect(tracked(...move)).toEqual(untouched)
})

test('T1943 presses, releases, drags, the wheel and keys still count beside motion', () => {
    for (const action of ['0;1;2M', '0;1;2m', '35;1;2m', '32;1;2M', '33;1;2M', '34;1;2M', '64;1;2M', '65;1;2M']) {
        expect(tracked('\x1b[<', action).typed, action).toBe(1)
        expect(tracked(move + '\x1b[<' + action + move).typed, action).toBe(1)
    }
    for (const key of ['x', '\r', '\x1b[A', '\x1b[200~' + move + '\x1b[201~']) {
        expect(tracked(move + key).typed, key).toBe(1)
        expect(tracked(key + move).typed, key).toBe(1)
    }
})
