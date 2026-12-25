import fs from 'fs'
import path from 'path'
import { test, expect } from '@playwright/test'
import { startupPromptAnswer } from '../../src/renderer/src/utils/startupPrompts'

/**
 * T1535 (unit) — a startup question is answered while it is the last thing on the screen, with only its own rows under it;
 * else it is left to the person. The questions that agents really drew are answered as before.
 */

const DOWN_ENTER = ['\x1b[B', '\r']
const QUESTION = [' Trust this folder?', ' ❯ No, exit', '   Yes, I trust this folder']
const HINT = ' enter to confirm · esc to cancel'

test('T1535 with only its own rows under it, the question is answered', () => {
    for (const under of [[], ['', ''], [HINT], [HINT, ''], [' enter to confirm · esc to', ' cancel'], [HINT, ' Trusting: /work']]) {
        expect(startupPromptAnswer([...QUESTION, ...under]), under.join('|')).toEqual(DOWN_ENTER)
    }
    expect(startupPromptAnswer([' ❯ No, exit', '   Yes, I trust this folder and its repository', HINT])).toEqual(DOWN_ENTER)
})

test('T1535 with anything else under it, it is left to the person', () => {
    for (const under of [['Something else.'], [HINT, 'Something else.'], ['', '', 'Something else.'], [HINT, '', '  Something else.', '']]) {
        expect(startupPromptAnswer([...QUESTION, ...under]), under.join('|')).toBeNull()
    }
})

test('T1535 a row that says more than the option is not the option', () => {
    expect(startupPromptAnswer(['   No, exit', ' ❯ Yes, I trust this folder and more', HINT])).toBeNull()
    expect(startupPromptAnswer([' ❯ Yes, I trust this folder', HINT])).toBeNull()
})

test('T1535 the questions agents drew are answered as before', () => {
    const drawn = (name: string): string[] => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split(/\r?\n/)
    expect(startupPromptAnswer(drawn('agy/agy-1.5.16-trust.txt'))).toEqual(['\r'])
    for (const columns of [100, 60, 40]) expect(startupPromptAnswer(drawn(`codex-178/git-trust-${columns}.txt`)), `${columns}`).toEqual(['\r'])
    expect(startupPromptAnswer(drawn('codex-178/update-menu.txt'))).toEqual(['2'])
    expect(startupPromptAnswer(drawn('prompts/codex-0.166-trust.txt'))).toEqual(['\r'])
})
