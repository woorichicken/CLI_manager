import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'

type DraftStore = typeof import('../../src/renderer/src/components/ChatView/draftStore')

/** The store reads and reports as it loads, so another spec of this worker may have loaded it already. */
function withFreshStore(api: unknown, saved: Record<string, string>, use: (store: DraftStore) => void): void {
    const key = require.resolve('../../src/renderer/src/components/ChatView/draftStore')
    const loaded = require.cache[key]
    const window = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const drafts = localStorage.getItem('chat-drafts')
    delete require.cache[key]
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { api } })
    localStorage.setItem('chat-drafts', JSON.stringify(saved))
    try {
        use(require(key) as DraftStore)
    } finally {
        if (loaded) require.cache[key] = loaded
        else delete require.cache[key]
        if (window) Object.defineProperty(globalThis, 'window', window)
        else delete (globalThis as { window?: unknown }).window
        if (drafts === null) localStorage.removeItem('chat-drafts')
        else localStorage.setItem('chat-drafts', drafts)
    }
}

test('T2211 the app hears which sessions have words waiting in their Chat box', () => {
    const reports: string[][] = []
    const api = { reportChatDrafts: (ids: string[]) => void reports.push(ids) }
    withFreshStore(api, { kept: 'from the last run', blank: '  \n' }, ({ saveDraft, replaceDraft, noteDraftFiles }) => {
        expect(reports, 'told as the window loads').toEqual([['kept']])
        saveDraft('a', 'h')
        saveDraft('a', 'hello')
        expect(reports.slice(1), 'once, not at every key').toEqual([['kept', 'a']])
        saveDraft('a', '   ')
        replaceDraft('kept', '')
        expect(reports.at(-1)).toEqual([])

        noteDraftFiles('a', true)
        expect(reports.at(-1)).toEqual(['a'])
        saveDraft('a', 'about this file')
        saveDraft('a', '')
        expect(reports.at(-1), 'the words went, the file did not').toEqual(['a'])
        noteDraftFiles('a', false)
        expect(reports.at(-1)).toEqual([])
    })
})
