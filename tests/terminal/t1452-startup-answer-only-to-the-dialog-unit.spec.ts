import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { startupPromptAnswer, watchStartupPrompts } from '../../src/renderer/src/utils/startupPrompts'

/**
 * T1452 (unit) — After a restart the app answers Claude's folder question for a session it resumes. It answers the question
 * and nothing that only looks like it: with Claude's input box on screen no key is typed, whatever the conversation says.
 */

const BOX = ['────────────────────', '❯ half a messa', '────────────────────', '  ? for shortcuts']
const DIALOG = ['  ❯ No, exit', '    Yes, I trust this folder']

test('T1452 with the message box on screen no key is typed (a part)', () => {
    expect(startupPromptAnswer(['⏺ Pick this one:', '  Yes, I trust this folder', '', ...BOX])).toBeNull()
})

test('T1452 with the message box on screen no key is typed (the whole)', () => {
    expect(startupPromptAnswer(['⏺ It asks:', ...DIALOG, '', '  Then press Enter.', '', ...BOX])).toBeNull()
})

test('T1452 with a message box under it the question is left to the person, however the box starts', () => {
    // the box as Claude Code 2.1.358 drew it at 100 and at 44 columns, empty and with a letter in it
    for (const columns of [100, 44]) {
        for (const row of ['❯\u00a0 ', '!\u00a0 ', '!\u00a0e ']) {
            const rule = '─'.repeat(columns)
            expect(startupPromptAnswer([...DIALOG, '', rule, row, rule]), `${columns} ${row}`).toBeNull()
        }
    }
})

test('T1452 the question itself is still answered', () => {
    const live = [' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel']
    expect(startupPromptAnswer(live)).toEqual(['\x1b[B', '\r'])
    expect(startupPromptAnswer(['⏺ It asks:', ...DIALOG, '', '', ...live])).toEqual(['\x1b[B', '\r'])
    expect(startupPromptAnswer(['  No, exit', '❯ Yes, I trust this folder'])).toEqual(['\r'])
})

test('T1452 the program is answered at the bottom of its terminal, also while the person reads further up', async () => {
    const term = new Terminal({ cols: 80, rows: 8, scrollback: 100, allowProposedApi: true })
    const write = (rows: string[]): Promise<void> => new Promise((done) => term.write(rows.join('\r\n'), done))
    await write(['✨ Update available! 0.155.1 -> 0.159.2', '› 1. Update now', '  2. Skip', '  Press enter to continue', ...Array<string>(20).fill('')])
    term.scrollToTop()

    const keys: string[] = []
    const stop = watchStartupPrompts(term, async (key) => keys.push(key) > 0)
    await write([' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel'])
    expect(term.buffer.active.viewportY).toBe(0)
    await expect.poll(() => keys, { timeout: 5_000 }).toEqual(['\x1b[B', '\r'])
    stop()
    term.dispose()
})
