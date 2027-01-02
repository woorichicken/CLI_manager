import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'
import { ID, twoSenders } from './fixtures/two-senders'
import { draftFromTerminal, noteRefused } from '../../src/renderer/src/components/ChatView/draftHandoff'
import { readDraft, returnToDraft } from '../../src/renderer/src/components/ChatView/draftStore'
import type { ChatTransport } from '../../src/shared/conversation'

/** T2277 — the terminal loses the Enter of a Chat message: its words are in the input line and back in the Chat, and one copy is left. */

for (const [words, since, kept] of [
    ['yes', '', 'yes'],
    ['yes', 'and the lint', 'yes\nand the lint'],
    ['회신은 내일'.normalize('NFD'), '', '회신은 내일'.normalize('NFD')],
    ['look at the build ', '', 'look at the build '],
    ['look at  the build', '', 'look at  the build\nlook at the build']
]) test(`T2277 «${words.normalize('NFC')}»${since ? ' with more written since' : ''}: in the Chat as ${JSON.stringify(kept.normalize('NFC'))}, and the input line is empty`, async () => {
    const it = await twoSenders({ losesEnter: true })
    const session = `${words} ${since}`
    expect(await it.chat.send(ID, words)).toMatchObject({ status: 'rejected', reason: 'not_submitted' })
    expect(it.pane.draft.trim()).toBe(words.trim())
    if (since) returnToDraft(session, since)
    returnToDraft(session, words)
    noteRefused(session, { line: words, words, paths: [] })
    await draftFromTerminal({ takeTerminalDraft: () => it.chat.takeTerminalDraft(ID) } as unknown as ChatTransport, session)
    expect([readDraft(session), it.pane.draft, it.prompts]).toEqual([kept, '', []])
})
