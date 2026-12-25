import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import { addToDraft, onDraftReplaced, readDraft, saveDraft } from '../../src/renderer/src/components/ChatView/draftStore'
import { splitReply, withReply } from '../../src/shared/replyTo'

/** T1496 — what is added to a draft goes under its words, is told to the box on screen, and leaves a reply's quote alone. */

test.describe('T1496 adding to a draft', () => {
    const heard = (id: string, add: string): string[] => {
        const texts: string[] = []
        const stop = onDraftReplaced(id, (text) => texts.push(text))
        addToDraft(id, add)
        stop()
        return texts
    }

    test('under the words there, or alone; the box on screen hears it', () => {
        saveDraft('one', 'half a thought')
        expect(heard('one', 'picked')).toEqual(['half a thought\npicked'])
        expect(heard('two', 'picked')).toEqual(['picked'])
        expect([readDraft('one'), readDraft('two')]).toEqual(['half a thought\npicked', 'picked'])
    })

    test('a reply keeps its quote, with words or without', () => {
        const reply = { at: null, quote: 'Use the blue one.' }
        for (const [words, both] of [['half a thought', 'half a thought\npicked'], ['', 'picked']]) {
            saveDraft('quoting', withReply(reply, words))
            const [text] = heard('quoting', 'picked')
            expect(splitReply(text)).toEqual({ reply, words: both })
            expect(readDraft('quoting')).toBe(text)
        }
    })
})
