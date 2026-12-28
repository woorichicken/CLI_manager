import { expect, test } from '@playwright/test'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { replyService } from './fixtures/reply-service'
import { keptDrafts } from '../../src/renderer/src/utils/keptDrafts'
import type { ChatAgent } from '../../src/shared/conversation'

test('T1886 rejection restores the destination of the original words even after another edit', async () => {
    const drafts = keptDrafts<string, string>('idle')
    drafts.set('r', { text: 'before', context: 'first' })
    await drafts.send('r', 'sending', async () => {
        drafts.set('r', { text: 'after', context: 'second' })
    }, () => ({ status: 'rejected', back: true }))
    expect(drafts.get('r')).toEqual({ text: 'before\nafter', context: 'first', status: 'rejected' })
})

for (const agent of ['claude', 'codex', 'opencode'] as ChatAgent[]) {
    test('T1886 ' + agent + ' checks the original target again during send, before typing or queuing', async () => {
        let id = 'initial'
        let switchOnRead = false
        const typed: string[] = []
        const rule = '─'.repeat(80)
        const service = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId: id, cliToolName: agent, remoteHost: 'Mini' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: {
                screen: () => [rule, '❯ ', rule, '  ? for shortcuts'],
                flush: async () => { if (switchOnRead) id = 'next' },
                lastOutputAt: () => 1, hasExited: () => false,
                showsAwaitingInput: () => false, inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' })
            },
            hasTerminal: () => true, writeInput: () => undefined,
            type: async (_, text) => { typed.push(text); return true },
            onChange: () => undefined, agentProcess: async () => '4242'
        })
        try {
            const { draftTarget } = await service.getConversation('s', 1)
            expect(draftTarget).toBeTruthy()
            switchOnRead = true
            const result = await service.send('s', 'reply', undefined, { draftTarget })
            const next = await service.getConversation('s', 1)
            expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed', currentTarget: next.draftTarget })
            expect(typed).toEqual([])
            expect(next.queued).toEqual([])
        } finally { service.forget('s') }
    })
}

for (const duringPaste of [false, true]) {
    test('T1886 a first Codex ID found ' + (duringPaste ? 'between paste and Enter' : 'before delivery') + ' needs an omitted target', async () => {
        for (const options of [{ draftTarget: null }, {}]) {
            const { service, state } = replyService('codex')
            try {
                expect((await service.getConversation('s', 1)).draftTarget).toBeUndefined()
                if (duringPaste) state.discoverOnPaste = true
                else state.id = 'found'
                const result = await service.send('s', 'reply', undefined, options)
                if ('draftTarget' in options) {
                    expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed' })
                    expect(state.keys).toEqual(duringPaste ? ['reply'] : [])
                } else {
                    expect(result.status).toBe('sent')
                    expect(state.keys).toEqual(['reply', '\r'])
                }
            } finally { service.forget('s') }
        }
    })
}
