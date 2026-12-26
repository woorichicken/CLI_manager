import { expect, test } from '@playwright/test'
import { noticeParts } from '../../src/renderer/src/components/Notices/noticeFormat'

test('notice title uses the first line or its first sentence without losing a single character', () => {
    for (const [title, rest] of [
        ['Update 1.2. Wait!', '\r\n\n  Then continue.'],
        ['Short. Two sentences.', ''],
        ['Wait for 1.2.', ' Then ' + 'continue '.repeat(20)],
        ['Check the shop!', ' Wait. '.repeat(20)],
        ['a'.repeat(63), '📚 after the cut\n'],
        ['b'.repeat(64), 'anything\r\n']
    ]) {
        const text = title + rest
        const parts = noticeParts(text)
        expect(parts.title).toBe(title)
        expect(parts.title + parts.body).toBe(text)
    }
})
