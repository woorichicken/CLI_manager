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

    for (const [what, went, typed, left] of [
        ['went', true, '', ''],
        ['went, more typed since', true, 'and the logs', 'and the logs'],
        ['did not go', false, '', 'the queue'],
        ['did not go, more typed since', false, 'and the logs', 'the queue / and the logs']
    ] as const) {
        test(`a send that ${what}`, async () => {
            const drafts = keptDrafts<string>('idle', ' / ')
            drafts.set('a', { text: 'the queue' })
            const sent = drafts.send('a', 'sending', async (text) => {
                expect([text, drafts.get('a')]).toEqual(['the queue', { text: '', status: 'sending' }])
                drafts.set('a', { text: typed })
                return went
            }, (result) => ({ status: result ? 'sent' : 'rejected', back: !result }))
            expect(await sent).toBe(went)
            expect(drafts.get('a')).toEqual({ text: left, status: went ? 'sent' : 'rejected' })
        })
    }

    test('a send that broke gives its words back', async () => {
        const drafts = keptDrafts<string>('idle')
        drafts.set('a', { text: 'the queue' })
        await expect(drafts.send('a', 'sending', () => Promise.reject(new Error('gone')), () => ({ status: 'sent', back: false }))).rejects.toThrow('gone')
        expect(drafts.get('a')).toEqual({ text: 'the queue', status: 'idle' })
    })
})
