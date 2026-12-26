import { expect, test } from '@playwright/test'
import { noticeParts } from '../../src/renderer/src/components/Notices/noticeFormat'

test('notice title keeps the complete first sentence including filenames in parentheses', () => {
    const title = '점검 중에는 주문 처리와 재고 확인을 위해 쓰는 프로그램을 다시 켜지 마세요(tool2 start·restart·resurrect, node dist/src/cli.js, dev 실행 모두).'
    const body = ' 점검이 끝나면 알려 드립니다.'
    expect(noticeParts(title + body)).toEqual({ title, body })
    expect(noticeParts('Short. Two sentences.')).toEqual({ title: 'Short.', body: ' Two sentences.' })
})

test('notice titles include the words after a list marker or leading punctuation', () => {
    for (const [title, body] of [
        ['1. 새 세션은 스튜디오 맥에서 여세요', '\n2. 시험은 다른 맥에서 돌립니다.'],
        ['12. 점검이 끝났습니다.', ' 다시 시작하세요.'],
        ['2) 시험을 시작합니다.', ' 결과를 확인하세요.'],
        ['가. 파일을 저장하세요.', ' 그다음 닫으세요.'],
        ['a. Save the file.', ' Then close it.'],
        ['... 잠시 기다려 주세요.', ' 곧 끝납니다.'],
        ['2) ... 확인해 주세요.', '\n다음 순서입니다.'],
        ['...\n작업을 시작합니다.', ' 다음 공지를 기다려 주세요.'],
        ['Node 22.3 으로 올립니다.', ' 내일까지입니다.']
    ]) {
        expect.soft(noticeParts(title + body)).toEqual({ title, body })
    }
})

test('notice titles stop at a line, sentence or word boundary and keep the exact source', () => {
    for (const [title, rest] of [
        ['Update 1.2.', ' Wait!\r\n\n  Then continue.'],
        ['No punctuation', '\n  Continue here.'],
        ['Wait for 1.2.', ' Then ' + 'continue '.repeat(20)],
        ['Check the shop!', ' Wait. '.repeat(20)],
        ['한글 '.repeat(52).trimEnd(), ' 배송현황입니다. 확인해 주세요.'],
        ['a'.repeat(159), '📚afterthecut\n'],
        ['b'.repeat(160), 'anything\r\n'],
        ['x'.repeat(150), ' anotherlongword']
    ]) {
        const text = title + rest
        const parts = noticeParts(text)
        expect(parts.title).toBe(title)
        expect(parts.title + parts.body).toBe(text)
    }
})
