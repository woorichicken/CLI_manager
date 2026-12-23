import { expect, test } from '@playwright/test'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'

function typed(...chunks: string[]): number {
    const tracker = new CLISessionTracker()
    let count = 0
    for (const chunk of chunks) tracker.processInput('t', chunk, () => undefined, () => { count++ })
    return count
}

/** What xterm 6 sends back to the startup queries of codex-cli 0.178.0 and Claude Code 2.1.356. */
const REPLIES = {
    'DECRQM 8': '\x1b[8;0$y',
    'DECRQM ?1007': '\x1b[?1007;0$y',
    'DECRQM set mode': '\x1b[?2004;1$y',
    'device attributes': '\x1b[?1;2c',
    'cursor position': '\x1b[1;1R',
    'foreground colour': '\x1b]10;rgb:e5e5/e7e7/ebeb\x1b\\',
    'background colour': '\x1b]11;rgb:0000/0000/0000\x1b\\'
}

const PERSON = {
    letter: 'a', hangul: '한', enter: '\r', newline: '\n', tab: '\t', 'shift tab': '\x1b[Z',
    'ctrl c': '\x03', backspace: '\x7f', up: '\x1b[A', 'up (application)': '\x1bOA', 'ctrl right': '\x1b[1;5C',
    delete: '\x1b[3~', 'shift enter (kitty)': '\x1b[13;2u', 'alt b': '\x1bb',
    paste: '\x1b[200~hello\x1b[201~', 'plain paste': 'hello', 'pasted reply text': '8;0$y'
}

test('T854 a terminal reply is not input from a person', () => {
    for (const [name, reply] of Object.entries(REPLIES)) {
        expect(typed(reply), name).toBe(0)
        expect(typed(reply.slice(0, 4), reply.slice(4)), `${name}, split`).toBe(0)
        const tracker = new CLISessionTracker()
        tracker.processInput('t', reply, () => undefined)
        expect(tracker.getPendingInput('t'), name).toEqual({ text: '', uncertain: false })
        expect(tracker.hasReceivedInput('t'), name).toBe(false)
    }
})

test('T854 keys a person presses still count, also right after a reply', () => {
    for (const [name, key] of Object.entries(PERSON)) {
        expect(typed(key), name).toBe(1)
        expect(typed(REPLIES['DECRQM 8'], key), `${name}, after a reply`).toBe(1)
        expect(typed(REPLIES['DECRQM 8'] + key), `${name}, in the chunk of a reply`).toBe(1)
    }
})
