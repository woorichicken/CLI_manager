import { SUBMISSION_COVERED, type ConversationSnapshot } from '../../../../shared/conversation'

export interface CoveredSubmission {
    sessionId: string
    remoteHost?: string
    target: string
    totalTurns: number
    lastReply: string
    text: string
}

export function coveredSubmission(notice: string, text: string, before?: ConversationSnapshot): CoveredSubmission | undefined {
    if (!notice.startsWith(SUBMISSION_COVERED) || before?.agent !== 'opencode' || !before.draftTarget ||
        before.unavailable || before.catchingUpWith || before.truncated || /^[!/]/.test(text.trimStart())) return
    const last = before.turns.at(-1)
    if (last?.role !== 'assistant' || !last.ts) return
    return {
        sessionId: before.sessionId, remoteHost: before.remoteHost, target: before.draftTarget,
        totalTurns: before.totalTurns, lastReply: last.ts, text
    }
}

export function recordedQuestion(sent: CoveredSubmission, now: ConversationSnapshot): boolean {
    if (now.agent !== 'opencode' || now.sessionId !== sent.sessionId || now.remoteHost !== sent.remoteHost ||
        now.draftTarget !== sent.target || now.unavailable || now.catchingUpWith || now.truncated ||
        now.totalTurns !== sent.totalTurns + 2) return false
    const [previous, user, reply] = now.turns.slice(-3)
    return previous?.role === 'assistant' && previous.ts === sent.lastReply &&
        user?.role === 'user' && !user.via && Date.parse(user.ts ?? '') > Date.parse(sent.lastReply) &&
        user.parts.length === 1 && user.parts[0].kind === 'text' && user.parts[0].text === sent.text &&
        reply?.role === 'assistant' && reply.parts.some(part => part.kind === 'tool' && part.name === 'question' &&
            (part.state === 'pending' || part.state === 'ok'))
}
