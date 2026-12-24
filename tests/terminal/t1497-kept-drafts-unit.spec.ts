import { test, expect } from '@playwright/test'
import { keptDrafts } from '../../src/renderer/src/utils/keptDrafts'

/** T1497 — the words of a small box that comes and goes are kept by whom they are for, with what became of the last send. */

test.describe('T1497 kept drafts', () => {
    test('each has its own, and nothing is kept of an empty one', () => {
        const drafts = keptDrafts<string>('idle')
        drafts.set('a', { text: 'for a' })
        drafts.set('b', { text: 'for b', status: 'rejected' })
        expect([drafts.get('a'), drafts.get('b'), drafts.get('c')]).toEqual([{ text: 'for a', status: 'idle' }, { text: 'for b', status: 'rejected' }, { text: '', status: 'idle' }])
        drafts.set('a', { text: '' })
        expect(drafts.get('a')).toBe(drafts.get('c'))
    })

    test('a send that went takes its own words, not those typed since', () => {
        const drafts = keptDrafts<string>('idle')
        drafts.set('a', { text: 'first', status: 'sending' })
        drafts.sent('a', 'first', 'sent')
        expect(drafts.get('a')).toEqual({ text: '', status: 'sent' })
        drafts.set('a', { text: 'second', status: 'sending' })
        drafts.set('a', { text: 'second, and third' })
        drafts.sent('a', 'second', 'sent')
        expect(drafts.get('a')).toEqual({ text: 'second, and third', status: 'sent' })
    })
})
