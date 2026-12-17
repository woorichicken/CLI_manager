import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { readPrompt } from '../../src/main/promptScreen'

/**
 * T536 — a long AskUserQuestion question is read whole (PR #384 review, fb-1217-chat W4; the backlog's «질문이 8줄을
 * 넘으면 키 안내가 질문 자리에 온다»).
 *
 * Real Claude Code 2.1.351 screens (haiku, a scratch folder, 2026-12-17, the folder path shortened) of one question of
 * 432 characters, the pty at 100, 60 and 44 columns — the last two a narrow split, the phone's width: «Ask · 배포», the
 * question behind a «│» bar over 7, 13 and 19 rows, two options and «Type something else».
 *
 * Before: past 8 rows the question block was not read as one, and the card's question was its last row («보시는지 알려
 * 주세요?», «주세요?»); at 100 columns it was cut at 300 characters — before the sentence that asks. Now the rows behind
 * the bar are the question however many, and an asked question keeps up to 1500 characters.
 */

const LONG =
    '이번 배포 전에 마지막으로 확인하고 싶은 것이 있습니다. 결제 모듈의 환불 반올림 규칙을 바꾸면 지난 분기 정산 보고서와 숫자가 어긋날 수 있고, ' +
    '재무팀은 그 차이를 수동으로 맞춰야 합니다. 또한 모바일 앱의 구버전 사용자는 서버가 보내는 새 금액 형식을 읽지 못해 화면에 0원이 보일 위험이 있으며, ' +
    '이 위험은 앱 강제 업데이트 공지가 나가기 전까지 사흘 정도 계속됩니다. 고객센터에는 이미 비슷한 문의가 몇 건 들어와 있고, 마케팅팀은 다음 주 월요일에 할인 행사를 시작합니다. ' +
    '이 모든 사정을 고려했을 때, 이번 주 금요일 저녁에 환불 반올림 변경을 그대로 배포하는 것이 맞다고 보시는지, 아니면 할인 행사가 끝난 뒤로 미루는 것이 맞다고 보시는지 알려 주세요?'

const screen = (name: string): string[] =>
    fs.readFileSync(path.join(__dirname, 'fixtures/prompts', name), 'utf8').replace(/\s+$/, '').split('\n')

test.describe('T536 a long question behind the quote bar is the card\'s question, whole', () => {
    for (const width of [100, 60, 44]) {
        test(`${width} columns`, () => {
            const rows = screen(`claude-2.1.351-ask-long-${width}.txt`)
            expect(rows.filter((line) => /^\s*│ /.test(line)).length).toBe({ 100: 7, 60: 13, 44: 19 }[width])
            const menu = readPrompt(rows, 'claude')!
            expect(menu.kind).toBe('question')
            expect(menu.question).toBe(LONG)
            expect(menu.options.map((option) => [option.label, option.custom === true])).toEqual([
                ['금요일 배포', false],
                ['행사 뒤로', false],
                ['Type something else', true]
            ])
            expect(menu.answerable).toBe(true)
        })
    }

    test('the three widths are the same question to answer (one signature would not be expected: the words wrap, the menu is one)', () => {
        const questions = [100, 60, 44].map((width) => readPrompt(screen(`claude-2.1.351-ask-long-${width}.txt`), 'claude')!.question)
        expect(new Set(questions).size).toBe(1)
    })
})
