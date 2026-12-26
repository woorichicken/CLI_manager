import { test, expect } from '@playwright/test'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { chatSendOptions } from '../../src/shared/conversation'
import { maskSnapshot } from '../../src/main/phone/phoneApi'

for (const busy of [false, true]) {
    test('T1771 the current conversation owns ' + (busy ? 'queued messages' : 'direct messages'), async () => {
        let cliSessionId = 'first'
        let changeDuringRead = false
        const typed: string[] = []
        const rule = '─'.repeat(80)
        const service = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId, cliToolName: 'claude', remoteHost: 'Mini' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: {
                screen: () => [busy ? '✻ Reading… (8s · esc to interrupt)' : '', rule, '❯ ', rule, '  ? for shortcuts'],
                flush: async () => { if (changeDuringRead) cliSessionId = 'second' },
                lastOutputAt: () => 1, hasExited: () => false,
                showsAwaitingInput: () => false, inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' })
            },
            hasTerminal: () => true, writeInput: () => undefined,
            type: async (_, text) => { typed.push(text); return true },
            onChange: () => undefined, agentProcess: async () => '4242'
        })
        try {
            const first = maskSnapshot(await service.getConversation('s'), (line) => line)
            expect(first.conversationId).toBeUndefined()
            const unknown = chatSendOptions({ draftTarget: null })
            expect(await service.send('s', 'words', undefined, unknown)).toMatchObject({
                status: 'rejected', reason: 'conversation_changed', currentTarget: first.draftTarget
            })
            cliSessionId = 'second'
            const result = await service.send('s', 'words', undefined, { draftTarget: first.draftTarget })
            expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed' })
            expect(typed).toEqual([])
            expect((await service.getConversation('s')).queued).toEqual([])
            cliSessionId = 'first'
            changeDuringRead = true
            expect(await service.send('s', 'words', undefined, { draftTarget: first.draftTarget }))
                .toMatchObject({ status: 'rejected', reason: 'conversation_changed' })
            expect(typed).toEqual([])
            expect((await service.getConversation('s')).queued).toEqual([])
            changeDuringRead = false
            cliSessionId = 'first'
            expect((await service.send('s', 'words', undefined, { draftTarget: first.draftTarget })).status).toBe(busy ? 'queued' : 'sent')
        } finally {
            service.forget('s')
        }
    })
}
