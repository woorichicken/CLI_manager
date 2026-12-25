import { test, expect } from '@playwright/test'
import { dictationAnchor, placeDictation } from '../../src/renderer/src/components/ChatView/dictationText'
import { withReply } from '../../src/shared/replyTo'
import { followBox, wordsAfter, type DictatedPlace } from '../../src/renderer/src/components/ChatView/useDictation'

/** T1474 (unit) — where dictated words go once the box holds something the mic did not put there. */

/** A run started at the end of `text` that has heard `heard`. */
const run = (text: string, heard: string): DictatedPlace => {
    const anchor = dictationAnchor(text, text.length, text.length)
    return { anchor, box: placeDictation(anchor, heard).text, heard, settled: '' }
}
const next = (place: DictatedPlace, heard: string): string => placeDictation(place.anchor, wordsAfter(heard, place.settled)).text

test('T1474 text on lines of its own stays above and below the words', () => {
    const place = run('see', 'also')
    expect(next(followBox(place, 'see also\nfix this'), 'also that')).toBe('see also that\nfix this')
    expect(next(followBox(place, 'fix this\n\nsee also'), 'also that')).toBe('fix this\n\nsee also that')
    expect(next(followBox(place, 'one\n\nsee also\ntwo'), 'also that')).toBe('one\n\nsee also that\ntwo')
})

test('T1474 text that begins or ends as the words do is not taken for them', () => {
    const place = run('', 'also')
    expect(next(followBox(place, 'also fix it\n\nalso'), 'also that')).toBe('also fix it\n\nalso that')
    expect(next(followBox(place, 'also\nfix it also'), 'also that')).toBe('also that\nfix it also')
})

test('T1474 a box that was emptied, sent or typed in is not filled again with what was heard', () => {
    const place = run('see', 'also this')
    expect(next(followBox(place, ''), 'also this and that')).toBe('and that')
    expect(next(followBox(place, 'see also these two'), 'also this and that')).toBe('see also these two and that')
    const twice = followBox({ ...followBox(place, ''), box: 'and', heard: 'also this and' }, '')
    expect(next(twice, 'also this and that')).toBe('that')
})

test('T1474 a word heard again in another form belongs to what is settled', () => {
    expect(wordsAfter('also the footer', 'also the foot')).toBe('')
    expect(wordsAfter('안녕하세요 여러분.', '안녕')).toBe('여러분.')
    expect(wordsAfter('안녕하세요.', '안녕하세요')).toBe('')
    expect(wordsAfter('今日は天気。明日も', '今日は')).toBe('天気。明日も')
    expect(wordsAfter('also', 'also the foot')).toBe('')
    expect(wordsAfter('also', '')).toBe('also')
})

test('T1474 punctuation added to what is settled moves nothing', () => {
    expect(wordsAfter('Okay, so, first, fix the page, then the menu. And the footer', 'okay so first fix the page then the menu')).toBe('And the footer')
    expect(wordsAfter('안녕하세요. 로그인 고쳐 줘. 그리고 푸터도', '안녕하세요 로그인 고쳐 줘')).toBe('그리고 푸터도')
    expect(wordsAfter('今日は。明日も', '今日は')).toBe('明日も')
})

test('T1474 spaces changed in what is settled move nothing', () => {
    expect(wordsAfter('로그인 페이지를 고쳐 줘 그리고 푸터도', '로그인페이지를 고쳐줘')).toBe('그리고 푸터도')
    expect(wordsAfter('로그인페이지를 고쳐줘 그리고 푸터도', '로그인 페이지를 고쳐 줘')).toBe('그리고 푸터도')
})

test('T1474 the quote saved in front of the words is not one of them', () => {
    const reply = { at: null, quote: 'It is fixed.' }
    const place = run('see', 'also')
    expect(followBox(place, withReply(reply, 'see also'))).toBe(place)
    expect(next(followBox(place, withReply(reply, 'see also\nfix this')), 'also that')).toBe('see also that\nfix this')
    const bare = run('', '')
    expect(followBox(bare, withReply(reply, ''))).toBe(bare)
    const written = run(withReply(reply, 'see'), 'also')
    expect(followBox(written, written.box)).toBe(written)
})

test('T1474 a box nobody touched is as before', () => {
    const place = run('see', 'also')
    expect(followBox(place, 'see also')).toBe(place)
    expect(next(place, 'also that')).toBe('see also that')
})
