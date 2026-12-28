import { ConversationService } from '../../../src/main/ConversationService'
import { TranscriptReader } from '../../../src/main/TranscriptReader'
import type { ChatAgent } from '../../../src/shared/conversation'

/** Real Chat send, with a terminal that can discover its conversation between the paste and Enter. */
export function replyService(agent: ChatAgent, remote = false) {
    const state = { id: undefined as string | undefined, discoverOnPaste: false, question: false, keys: [] as string[] }
    const rule = '─'.repeat(80)
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: state.id, cliToolName: agent, remoteHost: remote ? 'Mini' : undefined }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => [rule, '❯ ', rule, '  ? for shortcuts'], flush: async () => true,
            lastOutputAt: () => 1, hasExited: () => false, showsAwaitingInput: () => state.question,
            inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' }), opencodeInput: () => ({ typed: '' })
        },
        hasTerminal: () => true, writeInput: () => undefined,
        type: async (_, text, allowed) => {
            const write = (key: string) => {
                if (allowed && !allowed()) throw Object.assign(new Error('revoked'), { code: 'revoked', details: { written: state.keys.length > 0 } })
                state.keys.push(key)
            }
            write(text)
            if (state.discoverOnPaste) state.id = 'found'
            write('\r')
            return true
        },
        onChange: () => undefined, agentProcess: async () => '4242'
    })
    return { state, service }
}
