import { useLayoutEffect, useMemo, useRef } from 'react'
import type { BoardNode } from '../../utils/board'
import type { WorkView } from '../../utils/workViews'
import type { BoardCardModel } from './BoardCard'
import type { WorkBot } from './useWorkBots'

export function useWorkLayout(view: WorkView, nodes: ReadonlyMap<string, BoardNode>, cards: ReadonlyMap<string, BoardCardModel>,
    unlinked: string[], isBot: (id: string) => boolean, isLead: (id: string) => boolean) {
    const turnCards = useMemo(() => {
        if (view !== 'list') return cards
        const result = new Map(cards)
        for (const parent of nodes.values()) {
            const leadName = cards.get(parent.id)?.name
            if (!leadName) continue
            for (const child of parent.children) {
                const card = cards.get(child.id)
                if (card && !card.leadName) result.set(child.id, { ...card, leadName })
            }
        }
        return result
    }, [view, cards, nodes])
    const teamNodes = useMemo(() => {
        if (view !== 'teams') return nodes
        const result = new Map(nodes)
        for (const id of unlinked) if (isBot(id) || isLead(id)) result.set(id, { id, children: [] })
        return result
    }, [view, nodes, unlinked, isBot, isLead])
    return { turnCards, teamNodes }
}

export function useBotPanel(active: boolean, bots: WorkBot[], peekId: string | null, cards: ReadonlyMap<string, BoardCardModel>, show: (id: string, go: boolean) => void) {
    const previous = useRef<WorkBot | undefined>(undefined)
    useLayoutEffect(() => {
        const last = previous.current
        previous.current = bots.find(bot => peekId && bot.sessionId === peekId)
        if (!active || !peekId || cards.has(peekId) || last?.sessionId !== peekId) return
        const replacement = bots.find(bot => bot.key === last.key)
        if (replacement?.sessionId) show(replacement.sessionId, false)
    }, [active, bots, peekId, cards, show])
}
