import { test, expect } from '@playwright/test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { readPrompt } from '../../src/main/promptScreen'

/**
 * T503 — fb-1217-chat (W3 measured, W1 fixed): Claude Code 2.1.351 grew its dialogs' key hint rows. The permission
 * prompt ends in `tab to amend · ctrl+x r to report unwanted prompt · esc to cancel` (a ctrl key followed by a bare
 * letter), the plan approval in `ctrl+g to edit in Vim · …plans/<name>.md · esc to cancel` (its plan file, cut from
 * the left). Neither part read as a key hint, so the menu was not taken as the last thing drawn and the Chat showed
 * no card. Screens recorded with the real 2.1.351 (2026-12-17, a scratch folder; paths masked at their length or
 * replaced). The question's hint row (`↑/↓ to navigate · enter to select · esc to cancel`) did not change.
 */

const screen = (name: string): string[] => readFileSync(join(__dirname, 'fixtures', 'prompts', name), 'utf8').replace(/\n$/, '').split('\n')

test.describe('T503 Claude 2.1.351 dialogs with the new hint rows still show their card', () => {
    test('the permission prompt with «ctrl+x r to report unwanted prompt»', () => {
        const menu = readPrompt(screen('claude-2.1.351-permission-report-hint.txt'), 'claude')
        expect(menu?.kind).toBe('permission')
        expect(menu?.question).toBe('Do you want to proceed?')
        expect(menu?.options.map((option) => option.label)).toEqual([
            'Yes',
            'Yes, and always allow access to',
            'Yes, and switch to auto mode · auto mode handles these prompts for you',
            'No'
        ])
        expect(menu?.options[0].selected).toBe(true)
    })

    test('the plan approval with its plan file in the hint row', () => {
        const menu = readPrompt(screen('claude-2.1.351-plan-approval.txt'), 'claude')
        expect(menu?.question).toBe('Would you like to proceed?')
        expect(menu?.options.map((option) => option.label)).toEqual(['Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change'])
    })

    test('a hint row with words that are no key hint still means the menu is not the last thing drawn', () => {
        const rows = screen('claude-2.1.351-permission-report-hint.txt')
        expect(readPrompt([...rows.slice(0, -1), ' tab to amend · ctrl+x r to report unwanted prompt · Password:'], 'claude')).toBeNull()
        expect(readPrompt([...rows.slice(0, -1), ' ctrl+g to edit in Vim · notes.txt · esc to cancel'], 'claude')).toBeNull()
    })
})
