import { test, expect } from '@playwright/test'
import { peekPanelStatus, pressAction, shellTailLines, SHELL_TAIL_LINES } from '../../src/renderer/src/utils/sessionPeek'

/**
 * T273 — the session panel beside the Board and the Map (fb-1203 cd60f1da · b943c54c), its pure parts. No Electron.
 *
 * A mouse click (event.detail ≥ 1) opens the panel; a keyboard press (Enter or Space, detail 0) goes to the session as
 * before. The panel's status dot speaks the thread panel's three words. A shell's panel shows its last lines, blank
 * rows under the prompt dropped. Fails on the code before this change: `utils/sessionPeek` does not exist.
 */

test.describe('T273 session peek unit', () => {
    test('a click peeks, a keyboard press goes', () => {
        expect(pressAction(1)).toBe('peek')
        expect(pressAction(2)).toBe('peek')
        expect(pressAction(0)).toBe('go')
    })

    test('the panel status in the thread panel words', () => {
        expect(peekPanelStatus('waiting')).toBe('waiting')
        expect(peekPanelStatus('working')).toBe('working')
        for (const state of ['idle', 'done', 'error'] as const) expect(peekPanelStatus(state)).toBe('idle')
    })

    test("a shell's last lines: trailing blanks dropped, the last ones kept", () => {
        expect(shellTailLines(['$ ls', 'a  b', '$ ', '', '   ', ''])).toEqual(['$ ls', 'a  b', '$ '])
        expect(shellTailLines(['', '', ''])).toEqual([])
        expect(shellTailLines([])).toEqual([])
        // a blank in the middle stays
        expect(shellTailLines(['one', '', 'two'])).toEqual(['one', '', 'two'])
        const many = Array.from({ length: SHELL_TAIL_LINES + 15 }, (_, i) => `line ${i}`)
        const tail = shellTailLines([...many, '', ''])
        expect(tail).toHaveLength(SHELL_TAIL_LINES)
        expect(tail[0]).toBe('line 15')
        expect(tail[tail.length - 1]).toBe(`line ${SHELL_TAIL_LINES + 14}`)
        expect(shellTailLines(['a', 'b', 'c'], 2)).toEqual(['b', 'c'])
    })
})
