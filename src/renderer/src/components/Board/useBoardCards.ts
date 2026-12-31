import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionPeek } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { agentOfCommand } from '../../../../shared/gettingStarted'
import { AGO_REFRESH_MS } from '../../hooks/useBoardPeeks'
import { judgedState, type DrawnStatus } from '../../hooks/useSessionScreenStatus'
import type { BotFaces } from '../../hooks/useBotFaces'
import { isAgentSession, useAgentPendingVersion } from '../../utils/agentSession'
import { formatAgo } from '../../utils/board'
import type { YourTurnMarks } from '../../../../shared/yourTurn'
import type { BotSessionEntry } from '../../utils/bots'
import type { BoardCardModel } from './BoardCard'

interface BoardCardsInput {
    active: boolean
    entries: readonly BotSessionEntry[]
    statuses: ReadonlyMap<string, DrawnStatus>
    peeks: ReadonlyMap<string, SessionPeek>
    marks: YourTurnMarks
    /** session id → the lead it sits under */
    leads: ReadonlyMap<string, string>
    botFaces: BotFaces
}

/** What each session's row says. An unchanged session keeps its object, so its memoised row skips the render. */
export function useBoardCards({ active, entries, statuses, peeks, marks, leads, botFaces }: BoardCardsInput): { cards: ReadonlyMap<string, BoardCardModel>; now: number } {
    const pending = useAgentPendingVersion()
    const [clock, setClock] = useState(0)
    useEffect(() => {
        if (!active) return
        const timer = setInterval(() => setClock(tick => tick + 1), AGO_REFRESH_MS)
        return () => clearInterval(timer)
    }, [active])
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const now = useMemo(() => Date.now(), [peeks, statuses, clock])
    const previous = useRef<ReadonlyMap<string, BoardCardModel>>(new Map())
    const cards = useMemo(() => {
        const sessionById = new Map(entries.map(entry => [entry.session.id, entry.session]))
        const map = new Map<string, BoardCardModel>()
        for (const { session, workspace } of entries) {
            const status = statuses.get(session.id)
            const state = status?.state ?? 'idle'
            const peek = peeks.get(session.id)
            const leadId = leads.get(session.id)
            const lead = leadId && leadId !== session.id ? sessionById.get(leadId) : undefined
            const line = state === 'waiting' && status?.question ? { line: status.question, lineKind: 'question' as const }
                : state === 'error' && status?.error ? { line: status.error, lineKind: 'error' as const }
                : state === 'working' && status?.retry ? { line: status.retry, lineKind: 'error' as const }
                : { line: peek?.lastLine ?? '', lineKind: 'line' as const }
            const model: BoardCardModel = {
                id: session.id,
                name: botFaces.titleOf(session),
                bot: botFaces.faceOf(session),
                state,
                under: status?.under,
                ...line,
                ago: formatAgo(peek?.lastOutputAt, now),
                agent: chatAgentOf(session.cliToolName) ?? session.remote?.conversation?.agent ?? agentOfCommand(session.cliCommand ?? session.initialCommand ?? session.remote?.command),
                talk: session.role === 'talk',
                seenFollowUp: marks[session.id]?.seenFollowUp,
                checkedThrough: marks[session.id]?.checkedThrough,
                chat: isAgentSession(session),
                conversationId: session.remote?.conversation?.id ?? session.cliSessionId,
                turnEndedAt: marks[session.id]?.at,
                quietSince: judgedState(status) === 'working' ? undefined : peek?.lastOutputAt,
                templateId: session.templateId,
                leadName: lead ? botFaces.titleOf(lead) : null,
                tags: session.tags ?? [],
                workspaceName: workspace.name,
                remoteHost: session.remote?.host,
                remoteCwd: session.remote?.cwd,
                ...(peek?.state === 'exited' ? { exited: true } : {})
            }
            const before = previous.current.get(session.id)
            map.set(session.id, before && sameCard(before, model) ? before : model)
        }
        previous.current = map
        return map
    }, [entries, statuses, peeks, marks, leads, now, botFaces, pending])
    return { cards, now }
}

function sameCard(a: BoardCardModel, b: BoardCardModel): boolean {
    return a.name === b.name && a.state === b.state && a.under === b.under && a.line === b.line && a.lineKind === b.lineKind && a.ago === b.ago
        && a.agent === b.agent && a.talk === b.talk && a.seenFollowUp === b.seenFollowUp && a.checkedThrough === b.checkedThrough && a.chat === b.chat && a.conversationId === b.conversationId && a.quietSince === b.quietSince && a.turnEndedAt === b.turnEndedAt && a.templateId === b.templateId
        && a.leadName === b.leadName && a.workspaceName === b.workspaceName
        && a.remoteHost === b.remoteHost && a.remoteCwd === b.remoteCwd && a.exited === b.exited && a.bot?.name === b.bot?.name && a.bot?.picture === b.bot?.picture && a.bot?.displayName === b.bot?.displayName && a.bot?.hostId === b.bot?.hostId
        && a.tags.join('\n') === b.tags.join('\n')
}
