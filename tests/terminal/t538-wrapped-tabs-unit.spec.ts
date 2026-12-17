import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { readPrompt } from '../../src/main/promptScreen'
import type { PromptMenu } from '../../src/shared/conversation'

/**
 * T538 — AskUserQuestion's tabs in a narrow pane (PR #384 review, fb-1217-chat W4: «탭 줄 끝 Submit 잘림 · 좁은 분할»).
 *
 * Real Claude Code 2.1.351 screens (haiku, a scratch folder, 2026-12-17, the folder path shortened): four questions
 * whose headers are the longest Claude allows (12 cells and more in Hangul), the pty at 100, 60 and 44 columns. The tab
 * row is not cut: it wraps — «Ask  배포일정확인   환불반올림규칙   알림대상고객군» over « 재무팀공유방식   Submit» at 60,
 * three rows at 44. Before, a wrapped row was not the tab bar: the card had no tabs and showed the bar's rows as its
 * context, and the review's question was the key hint «enter to select · esc to cancel» with no answers listed. Now the
 * narrow reads are the wide read: the same question, tabs (✔ on the answered), context and answers.
 */

const screen = (name: string): string[] =>
    fs.readFileSync(path.join(__dirname, 'fixtures/prompts', `claude-2.1.351-ask-four-tabs-${name}.txt`), 'utf8').replace(/\s+$/, '').split('\n')
const card = (menu: PromptMenu | null) => menu && {
    question: menu.question,
    context: menu.context,
    steps: menu.steps?.map((step) => ({ label: step.label, answered: step.answered, submit: step.submit === true })),
    options: menu.options.map((option) => option.label)
}

test.describe('T538 a wrapped tab bar reads as the one-row bar', () => {
    test('the wide screens read as before: tabs, the question, the review\'s answers', () => {
        const first = card(readPrompt(screen('q1-100'), 'claude'))!
        expect(first.question).toBe('언제 배포할까요?')
        expect(first.steps).toEqual([
            { label: '배포일정확인', answered: false, submit: false },
            { label: '환불반올림규칙', answered: false, submit: false },
            { label: '알림대상고객군', answered: false, submit: false },
            { label: '재무팀공유방식', answered: false, submit: false },
            { label: 'Submit', answered: false, submit: true }
        ])
        expect(first.context).toEqual([])
        const review = card(readPrompt(screen('review-100'), 'claude'))!
        expect(review.question).toBe('Ready to submit your answers?')
        expect(review.context).toEqual(['배포일정확인 → 금요일', '환불반올림규칙 → 올림', '알림대상고객군 → 전체', '재무팀공유방식 → 메일'])
        expect(review.options).toEqual(['Submit answers', 'Cancel'])
    })

    for (const name of ['q1-60', 'q1-44']) {
        test(`${name}: the first question as at 100 columns`, () => {
            expect(card(readPrompt(screen(name), 'claude'))).toEqual(card(readPrompt(screen('q1-100'), 'claude')))
        })
    }

    test('q2-44: the second question, the first tab answered', () => {
        const second = card(readPrompt(screen('q2-44'), 'claude'))!
        expect(second.question).toBe('어떤 반올림을 쓸까요?')
        expect(second.context).toEqual([])
        expect(second.steps?.map((step) => [step.label, step.answered])).toEqual([
            ['배포일정확인', true],
            ['환불반올림규칙', false],
            ['알림대상고객군', false],
            ['재무팀공유방식', false],
            ['Submit', false]
        ])
    })

    for (const name of ['review-60', 'review-44']) {
        test(`${name}: the review as at 100 columns`, () => {
            expect(card(readPrompt(screen(name), 'claude'))).toEqual(card(readPrompt(screen('review-100'), 'claude')))
        })
    }
})
