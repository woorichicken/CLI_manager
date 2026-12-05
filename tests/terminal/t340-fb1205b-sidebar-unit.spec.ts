import { test, expect } from '@playwright/test'
import { splitGraphemes, splitMiddleName, truncateGraphemes } from '../../src/renderer/src/utils/middleTruncate'
import { MAX_MENTION_NAME_LENGTH, sessionMentionText } from '../../src/renderer/src/utils/sessionMentions'

/**
 * T340 — fb-1205b 갈래 B 유닛 시험 (Electron 없이):
 *   27732bb7 가운데 접기(splitMiddleName)와 말줄임(truncateGraphemes · sessionMentionText)이
 *   이모지(서로게이트 쌍)·국기·ZWJ 가족·피부색 수식·변이 선택자·보조 평면 한자를 반으로 자르지 않는다.
 */

const LONE_SURROGATE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

test.describe('T340 grapheme-safe middle truncation (27732bb7)', () => {
    test('splitMiddleName never splits surrogate pairs or grapheme clusters', () => {
        const samples = [
            '이모지 🚀 세션',
            '배포 🇰🇷 서버',
            '작업 👨‍👩‍👧‍👦 완료',
            '검수 👍🏽 완료',
            '하트 ❤️ 세션',
            '한자 𠮷 테스트',
            'a🚀b',
            '🚀',
            '',
            'worker-with-a-very-long-name-🚀-and-tail-123456'
        ]

        for (const name of samples) {
            for (const maxTail of [0, 1, 4, 12]) {
                const { head, tail, headCount, tailCount } = splitMiddleName(name, maxTail)
                expect(head + tail, `${name} (maxTail=${maxTail}) round-trip`).toBe(name)
                expect(LONE_SURROGATE.test(head), `head lone surrogate for ${name}`).toBe(false)
                expect(LONE_SURROGATE.test(tail), `tail lone surrogate for ${name}`).toBe(false)
                expect(splitGraphemes(head).length).toBe(headCount)
                expect(splitGraphemes(tail).length).toBe(tailCount)
                expect(tailCount).toBeLessThanOrEqual(maxTail)
                expect(headCount + tailCount).toBe(splitGraphemes(name).length)
            }
        }

        // Exact reported case: "이모지 🚀 세션" has 8 graphemes -> head 4, tail 4, 🚀 intact in tail.
        const reported = splitMiddleName('이모지 🚀 세션', 12)
        expect(reported.head).toBe('이모지 ')
        expect(reported.tail).toBe('🚀 세션')

        // Multi-codepoint graphemes stay whole in whichever half they fall into.
        const flag = splitMiddleName('배포 🇰🇷 서버', 12)
        expect(flag.head.includes('🇰🇷') || flag.tail.includes('🇰🇷')).toBe(true)

        const family = splitMiddleName('작업 👨‍👩‍👧‍👦 완료', 12)
        expect(family.head.includes('👨‍👩‍👧‍👦') || family.tail.includes('👨‍👩‍👧‍👦')).toBe(true)
    })

    test('truncateGraphemes and sessionMentionText do not cut emoji at the boundary', () => {
        const longWithEmoji = `${'a'.repeat(MAX_MENTION_NAME_LENGTH - 2)}🚀tail`
        const cut = truncateGraphemes(longWithEmoji, MAX_MENTION_NAME_LENGTH)
        expect(LONE_SURROGATE.test(cut)).toBe(false)
        expect(cut.endsWith('…')).toBe(true)
        expect(cut).toContain('🚀')

        const mention = sessionMentionText({ id: '12345678-aaaa-bbbb', name: longWithEmoji })
        expect(LONE_SURROGATE.test(mention)).toBe(false)
        expect(mention).toContain('🚀… (climanager://session/12345678)')
    })
})
