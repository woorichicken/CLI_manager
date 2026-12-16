import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { answerSteps, readPrompt, KEYS } from '../../src/main/promptScreen'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'

/**
 * T492 — fb-1216, the parts without an app.
 *
 * 4611b9d2 «질문이 GUI 에서 렌더링이 안됨»: Claude Code 2.1.348 draws AskUserQuestion with a new tab bar — «Ask  회신 방향 ✔
 * 직접 수정  Submit», no arrows or tick boxes — a lowercase key hint, «Type something else», and a review with no heading:
 * «Header:  answer» lines over «1. Submit answers · 2. Cancel». The reader knew 2.1.336's bar only: the card named its key
 * hint as the question, had no tabs, no typed answer, and the review read as one more question. The screens are real
 * 2.1.348 captures (haiku, a scratch folder, 2026-12-16), the folder path shortened.
 *
 * 09f06926 · 956b3abb «오류는 GUI 에서도 빨간색으로»: a turn that ended on an API error (Claude's `isApiErrorMessage`
 * record) is marked, so the Chat can draw it as an error, not as the agent's answer.
 */

const PROMPTS = path.join(__dirname, 'fixtures/prompts')
const screen = (name: string): string[] => fs.readFileSync(path.join(PROMPTS, name), 'utf8').replace(/\s+$/, '').split('\n')

test.describe('T492 4611b9d2 Claude Code 2.1.348 questions are cards', () => {
    test('the first tab: the whole question, its options, a typed answer, the tabs', () => {
        const menu = readPrompt(screen('claude-2.1.348-ask-two-tabs-q1.txt'), 'claude')!
        expect(menu).not.toBeNull()
        expect(menu.kind).toBe('question')
        expect(menu.question).toBe('지금 이 요청에 어떤 방향으로 답하면 좋을지 정해 주세요. 현재 작업 폴더에는 git 저장소가 없고, 앞선 대화에서 확인된 대상 파일도 없습니다. 그래서 회신 내용을 임의로 정하기보다, 원하시는 방향을 먼저 골라 주시면 그에 맞춰 진행하겠습니다.')
        expect(menu.options.map((option) => [option.label, option.selected, option.custom ?? false])).toEqual([
            ['요약 위주로 짧게 (추천)', true, false],
            ['자세히 풀어서', false, false],
            ['Type something else', false, true]
        ])
        expect(menu.options[0].description).toBe('결론과 핵심 근거만 짧게 정리해서 답합니다.')
        expect(menu.steps).toEqual([
            { label: '회신 방향', answered: false },
            { label: '직접 수정', answered: false },
            { label: 'Submit', answered: false, submit: true }
        ])
        expect(menu.context).toEqual([])
        expect(menu.answerable).toBe(true)
        expect(answerSteps(menu, { signature: menu.signature, optionIndex: 1 })).toEqual([{ key: KEYS.down }, { key: KEYS.enter }])
        expect(answerSteps(menu, { signature: menu.signature, customText: '둘 다' })).toEqual([{ key: KEYS.down }, { key: KEYS.down }, { text: '둘 다' }, { key: KEYS.enter }])
    })

    test('the second tab: the first is answered', () => {
        const menu = readPrompt(screen('claude-2.1.348-ask-two-tabs-q2.txt'), 'claude')!
        expect(menu.question).toContain('직접 수정해도 되는지 정해 주세요.')
        expect(menu.question).toContain("'제안만'을 고르시면 됩니다.")
        expect(menu.steps?.map((step) => [step.label, step.answered])).toEqual([['회신 방향', true], ['직접 수정', false], ['Submit', false]])
    })

    test('the review: Submit answers or Cancel, the answers listed', () => {
        const menu = readPrompt(screen('claude-2.1.348-ask-two-tabs-review.txt'), 'claude')!
        expect(menu).not.toBeNull()
        expect(menu.kind).toBe('review')
        expect(menu.question).toBe('Ready to submit your answers?')
        expect(menu.context).toEqual(['회신 방향 → 요약 위주로 짧게 (추천)', '직접 수정 → 제안만 (추천)'])
        expect(menu.options.map((option) => [option.label, option.selected])).toEqual([['Submit answers', true], ['Cancel', false]])
        expect(menu.steps?.map((step) => step.answered)).toEqual([true, true, false])
        expect(answerSteps(menu, { signature: menu.signature, optionIndex: 0 })).toEqual([{ key: KEYS.enter }])
    })

    test('the review with a long typed answer wrapped onto the next row: still the review, the row joined to its answer', () => {
        const lines = screen('claude-2.1.348-ask-two-tabs-review.txt').flatMap((line) =>
            line.startsWith('  직접 수정:') ? ['  직접 수정:  파일은 그대로 두고, 바꿀 곳과 이유를 줄마다', '              적어서 보여 주세요'] : [line])
        const menu = readPrompt(lines, 'claude')!
        expect(menu.kind).toBe('review')
        expect(menu.context).toEqual(['회신 방향 → 요약 위주로 짧게 (추천)', '직접 수정 → 파일은 그대로 두고, 바꿀 곳과 이유를 줄마다 적어서 보여 주세요'])
    })

    test('answered (something under it), or the agent writing a bar-like line: no card', () => {
        const lines = screen('claude-2.1.348-ask-two-tabs-review.txt')
        expect(readPrompt([...lines, '', "⏺ User answered Claude's questions:"], 'claude')).toBeNull()
        // an «Ask … Submit» line in the agent's words over its own list is not the dialog's bar
        expect(readPrompt(['⏺ Ask  them both   Submit', '', '  1. Submit answers', '  2. Cancel', '', '─'.repeat(40), '❯ ', '─'.repeat(40)], 'claude')).toBeNull()
    })

    test('one question: «Ask · 색깔» over it, no tabs; the typed answer goes down to its row, types, Enter (recorded)', () => {
        const menu = readPrompt(screen('claude-2.1.348-ask-single.txt'), 'claude')!
        expect(menu.kind).toBe('question')
        expect(menu.question).toBe('어떤 색이 좋아요?')
        expect(menu.steps).toBeUndefined()
        expect(menu.options.map((option) => [option.label, option.custom ?? false])).toEqual([['빨강', false], ['파랑', false], ['Type something else', true]])
        // recorded: ↓ ↓ on «Type something else», the words typed into its row, Enter → «어떤 색이 좋아요? → 보라색»
        expect(answerSteps(menu, { signature: menu.signature, customText: '보라색' })).toEqual([{ key: KEYS.down }, { key: KEYS.down }, { text: '보라색' }, { key: KEYS.enter }])
        expect(readPrompt(screen('claude-2.1.348-ask-single-typed.txt'), 'claude')?.options.at(-1)?.label).toBe('보라색')
        expect(readPrompt(screen('claude-2.1.348-ask-single-answered.txt'), 'claude')).toBeNull()
    })

    test('a multiple choice: tick boxes and the Submit row — Enter ticks (recorded), Enter on Submit goes on (as 2.1.319)', () => {
        const menu = readPrompt(screen('claude-2.1.348-ask-multi.txt'), 'claude')!
        expect(menu.question).toBe('어떤 과일을 살까요?')
        expect(menu.multi).toBe(true)
        expect(menu.options.map((option) => [option.label, option.checked])).toEqual([['사과', false], ['바나나', false], ['딸기', false], ['Type something else', false]])
        expect(menu.submitRow).toEqual({ label: 'Submit', selected: false, after: 3 })
        expect(menu.answerable).toBe(true)
        expect(answerSteps(menu, { signature: menu.signature, optionIndices: [0] })).toEqual([{ key: KEYS.enter }, { key: KEYS.down }, { key: KEYS.down }, { key: KEYS.down }, { key: KEYS.down }, { key: KEYS.enter }])
        expect(readPrompt(screen('claude-2.1.348-ask-multi-ticked.txt'), 'claude')!.options.map((option) => option.checked)).toEqual([true, false, false, false])
    })

    test('the 2.1.336 screens read as before', () => {
        const first = readPrompt(screen('claude-2.1.336-ask-two-tabs-q1.txt'), 'claude')!
        expect(first.steps?.map((step) => step.label)).toEqual(['이름표 모양', '붙일 범위', 'Submit'])
        expect(first.options.find((option) => option.custom)?.label).toBe('Type something.')
    })
})

test.describe('T492 09f06926 · 956b3abb a turn that ended on an API error is marked', () => {
    const at = (s: number): string => new Date(Date.UTC(2026, 11, 13, 3, 0, s)).toISOString()
    const line = (record: object): string => JSON.stringify(record)
    test('the error record is an error text, the answers around it are not', () => {
        const text = [
            line({ type: 'user', uuid: 'u1', timestamp: at(0), message: { role: 'user', content: '계속해줘' } }),
            line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(5), message: { role: 'assistant', content: [{ type: 'text', text: '다 했습니다.' }], stop_reason: 'end_turn' } }),
            line({ type: 'user', uuid: 'u2', parentUuid: 'a1', timestamp: at(10), message: { role: 'user', content: '진행하자' } }),
            line({
                type: 'assistant', uuid: 'e1', parentUuid: 'u2', timestamp: at(15), isApiErrorMessage: true, apiError: 'connection_failed',
                message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" }], stop_reason: 'stop_sequence' }
            })
        ].join('\n')
        const turns = parseClaudeTranscript(text)
        const texts = turns.filter((turn) => turn.role === 'assistant').flatMap((turn) => turn.parts.filter((part) => part.kind === 'text'))
        expect(texts.map((part) => [part.kind === 'text' ? part.text : '', part.kind === 'text' ? part.error ?? false : false])).toEqual([
            ['다 했습니다.', false],
            ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", true]
        ])
    })
})
