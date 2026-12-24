import { test, expect } from '@playwright/test'
import { startupPromptAnswer } from '../../src/renderer/src/utils/startupPrompts'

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

test('T1452 the question itself is still answered', () => {
    const live = [' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel']
    expect(startupPromptAnswer(live)).toEqual(['\x1b[B', '\r'])
    expect(startupPromptAnswer(['⏺ It asks:', ...DIALOG, '', '', ...live])).toEqual(['\x1b[B', '\r'])
    expect(startupPromptAnswer(['  No, exit', '❯ Yes, I trust this folder'])).toEqual(['\r'])
})
