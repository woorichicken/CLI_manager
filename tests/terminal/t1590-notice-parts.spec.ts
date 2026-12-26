import { expect, test } from '@playwright/test'
import { noticeParts } from '../../src/renderer/src/components/Notices/noticeFormat'

test('notice title keeps the complete first sentence including filenames in parentheses', () => {
    const title = '점검 중에는 주문 처리와 재고 확인을 위해 쓰는 프로그램을 다시 켜지 마세요(tool2 start·restart·resurrect, node dist/src/cli.js, dev 실행 모두).'
    const body = ' 점검이 끝나면 알려 드립니다.'
    expect(noticeParts(title + body)).toEqual({ title, body })
    expect(noticeParts('Short. Two sentences.')).toEqual({ title: 'Short.', body: ' Two sentences.' })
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
