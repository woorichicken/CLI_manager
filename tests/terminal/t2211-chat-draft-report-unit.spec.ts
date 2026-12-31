import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'

test('T2211 the app hears which sessions have words waiting in their Chat box', () => {
    const reports: string[][] = []
    Object.assign(globalThis, { window: { api: { reportChatDrafts: (ids: string[]) => void reports.push(ids) } } })
    localStorage.setItem('chat-drafts', JSON.stringify({ kept: 'from the last run', blank: '  \n' }))
    const { saveDraft, replaceDraft } = require('../../src/renderer/src/components/ChatView/draftStore') as typeof import('../../src/renderer/src/components/ChatView/draftStore')
    expect(reports, 'told as the window loads').toEqual([['kept']])
    saveDraft('a', 'h')
    saveDraft('a', 'hello')
    expect(reports.slice(1), 'once, not at every key').toEqual([['kept', 'a']])
    saveDraft('a', '   ')
    replaceDraft('kept', '')
    expect(reports.at(-1)).toEqual([])
})
