import { ConversationService } from '../../../src/main/ConversationService'
import type { ConversationTurn } from '../../../src/shared/conversation'

export function turn(role: ConversationTurn['role'], text: string, fields: Partial<ConversationTurn> = {}): ConversationTurn {
    return { role, ts: '2026-12-28T00:00:00Z', parts: [{ kind: 'text', text }], ...fields }
}

interface SnapshotCase {
    remote?: boolean
    known?: boolean
    behind?: boolean
    truncated?: boolean
    mark?: (turns: ConversationTurn[]) => ConversationTurn[]
}

export function workReader(turns: ConversationTurn[] | null, options: SnapshotCase = {}) {
    let reads = 0
    const service = new ConversationService({
        session: () => ({ cliToolName: 'codex', cliSessionId: 'thread', remoteHost: options.remote ? 'host' : undefined }),
        reader: {
            read: () => {
                reads++
                return turns && { turns, truncated: !!options.truncated, meta: null }
            },
            forget: () => undefined
        },
        mirror: { flush: async () => undefined, hasExited: () => false, codexInput: () => null, inputBox: () => null, showsAwaitingInput: () => false, screen: () => [], lastOutputAt: () => 0 },
        hasTerminal: () => true,
        catchingUpWith: () => options.behind ? 'host' : undefined,
        hostApiInputsKnown: () => options.known,
        markApiTurnsForSnapshot: async (_id: string, rows: ConversationTurn[]) => options.mark?.(rows) ?? rows,
        onChange: () => undefined
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    return {
        reads: () => reads,
        chat: () => service.getConversation('s', 3),
        work: () => service.getConversation('s', 3, { work: true })
    }
}
